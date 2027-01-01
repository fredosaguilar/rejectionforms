"""Multi-carrier service dashboard; live calls opt-in, no CRM writes."""
from __future__ import annotations
import logging, os, re, time, hmac, hashlib, json
from collections import defaultdict, deque
from datetime import date
from threading import Lock
from typing import Literal
from fastapi import Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from carrier_ivr import needs_state, prepare_policy_number, route_instructions, PolicyInputError, normalized_state

DEPARTMENTS = {"policy_service": "Policy service", "billing": "Billing", "claims": "Claims", "underwriting": "Underwriting", "agent_services": "Agent services"}
LIMIT = 24
SEARCH_LIMIT = 60   # counted apart: the page searches while someone types
WINDOW = 60
_recent = defaultdict(deque)
_lock = Lock()
_log = logging.getLogger("carrier_connect")

class CarrierRequest(BaseModel):
    action: Literal["search", "lookup", "validate", "start"]
    query: str = Field(default="", max_length=120)
    customerId: str = Field(default="", max_length=18)
    customerName: str = Field(default="", max_length=160)   # only to label the person's own recent calls
    policyKey: str = Field(default="", max_length=32)
    department: str = Field(default="", max_length=32)
    confirmed: bool = False
    policyState: str = Field(default="", max_length=20)

def allowed_customer(customer_id, scope, approved):
    return bool(re.fullmatch(r"[0-9]{1,18}", str(customer_id or ""))) and (scope == "all" or str(customer_id) in approved)

def as_date(value):
    try: return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError): return None

def eligible(records, today=None):
    """Return strictly active, dated policies across every named carrier."""
    today = today or date.today()
    rows, seen, duplicates = [], set(), set()
    for p in records:
        carrier = str(p.get("carrier") or "").strip()
        pid = str(p.get("policy_id") or "")
        number = str(p.get("number") or "").strip()
        effective, expires = as_date(p.get("effective")), as_date(p.get("expires"))
        if not (carrier and p.get("active") is True and str(p.get("status") or "").casefold()=="active"
                and effective and expires and effective <= today <= expires
                and re.fullmatch(r"[0-9]{1,18}",pid) and re.fullmatch(r"[-A-Za-z0-9 ]{5,40}",number)):
            continue
        key = "policy:"+pid
        if key in seen: duplicates.add(key)
        seen.add(key)
        rows.append({"key":key,"carrier":carrier[:100],"line":str(p.get("type") or "Policy")[:80],
                     "number":number,"requiresPolicyState":needs_state(carrier,number,p.get("policy_state")),
                     "policyState":normalized_state(p.get("policy_state")),"effective":effective.isoformat(),"expires":expires.isoformat()})
    return sorted((p for p in rows if p["key"] not in duplicates), key=lambda p:(p["carrier"].casefold(),p["line"].casefold(),p["key"]))

def not_eligible(records, limit=6):
    """One line for each policy left out of the choices, saying why."""
    chosen={p["key"] for p in eligible(records)}
    left=[]
    for p in records:
        if "policy:"+str(p.get("policy_id") or "") in chosen: continue
        status=str(p.get("status") or "").strip()
        if not p.get("active") or status.casefold()!="active": why=status if status and status.casefold()!="active" else "Not active"
        elif not str(p.get("carrier") or "").strip(): why="No carrier on file"
        elif not (as_date(p.get("effective")) and as_date(p.get("expires"))): why="Dates missing"
        elif not as_date(p["effective"])<=date.today()<=as_date(p["expires"]): why="Outside its dates"
        else: why="Policy number missing or not usable"
        left.append(" · ".join(x for x in (str(p.get("type") or "Policy")[:80],str(p.get("carrier") or "").strip()[:100],why) if x))
    return left[:limit]+([f"{len(left)-limit} more not available"] if len(left)>limit else [])

def _with_callable(rows, lines):
    cfg=_live_config()
    for r in rows: r["callable"]=bool(cfg) and find_line(r["carrier"],lines) is not None
    return rows

def us_number(raw):
    """A US/Canada number as +1XXXXXXXXXX, or None. Nothing else may be a
    transfer destination, so a typo cannot run up an international call."""
    text=str(raw or "").strip()
    if not re.fullmatch(r"\+?[0-9 ().-]{10,20}",text): return None
    digits=re.sub(r"\D","",text)
    if len(digits)==10 and not text.startswith("+"): digits="1"+digits
    return "+"+digits if re.fullmatch(r"1[2-9][0-9]{2}[2-9][0-9]{6}",digits) else None

def carrier_key(name):
    return " ".join(str(name or "").split()).casefold()

# Words that do not tell one carrier from another.
_COMMON={"the","insurance","ins","company","companies","co","corp","corporation","inc","llc","group"}

def _core(name):
    return tuple(w for w in re.findall(r"[a-z0-9]+",carrier_key(name).replace("'","")) if w not in _COMMON)

def find_line(carrier, lines):
    """The listed carrier for a policy's carrier. 'Progressive' and 'Progressive
    Insurance Co.' are the same; 'Progressive Commercial' is not, because it may
    have its own number. Two possible answers count as none."""
    exact=lines.get(carrier_key(carrier))
    if exact: return exact
    core=_core(carrier)
    found=[line for name,line in lines.items() if core and _core(name)==core]
    return found[0] if len(found)==1 else None

def _names(lines):
    return sorted((str(line.get("name") or key) for key,line in lines.items()),key=str.casefold)[:60]

def clean_notes(raw):
    """Menu tips guide the calling agent, so they must not carry account-sized numbers."""
    notes=" ".join(str(raw or "").split())
    return notes if len(notes)<=300 and not re.search(r"\d(?:[ -]?\d){4,}",notes) and "{{" not in notes else None

def parse_carriers(text):
    """Lines like 'Progressive, 877-776-2436'. Returns the carriers and the lines
    that could not be read."""
    found,bad={},[]
    for raw in str(text or "").splitlines():
        line=raw.strip()
        if not line: continue
        m=re.match(r"^(.*?[A-Za-z&.)].*?)[\s,:;\t|–—-]*((?:\+?1[ .-]?)?\(?[2-9][0-9]{2}\)?[ .-]?[0-9]{3}[ .-]?[0-9]{4})$",line)
        phone=us_number(m.group(2)) if m else None
        name=" ".join(m.group(1).split()).strip(" ,:;|-–—") if m else ""
        if not phone or not name or len(name)>100: bad.append(line[:80])
        else: found[carrier_key(name)]=(name,phone)
    return list(found.values()),bad

def dispatch(payload, *, search, policies, scope, approved, caller="", transfer=None, lines=None):
    lines=lines or {}
    if scope not in {"pilot","all"}:
        raise HTTPException(503,"Carrier Connect is not configured")
    if payload.action == "search":
        q = payload.query.strip()
        if len(q)<3: raise HTTPException(400,"Enter at least three characters")
        if scope=="pilot":
            # Do not read the full customer directory in pilot mode.
            rows = [{"id":cid,"name":name} for cid,name in approved.items()
                    if name and q.casefold() in name.casefold()]
        else:
            rows = search(q)
        result, seen, more = [], set(), False
        for c in rows:
            cid = str(c.get("id") or "")
            name = str(c.get("name") or "").strip()
            if name and allowed_customer(cid, scope, approved) and cid not in seen:
                if len(result)>=20:
                    more=True
                    break
                shown={"id":cid,"name":name[:160]}
                for field in ("contact","phone","email"):
                    if c.get(field): shown[field]=str(c[field])[:160]
                # Read with the search for the first few; looked up when chosen for the rest.
                if c.get("policies") is not None:
                    shown["policies"]=_with_callable(eligible(c["policies"]),lines)
                    shown["other"]=not_eligible(c["policies"])
                result.append(shown)
                seen.add(cid)
        return {"ok":True,"customers":result,"more":more,"onList":_names(lines)}
    if not allowed_customer(payload.customerId,scope,approved):
        raise HTTPException(403,"Customer not enabled")
    records=list(policies(payload.customerId))
    rows=eligible(records)
    if payload.action=="lookup":
        return {"ok":True,"policies":_with_callable(rows,lines),"onList":_names(lines)}
    if not payload.confirmed or payload.department not in DEPARTMENTS or not re.fullmatch(r"policy:[0-9]{1,18}",payload.policyKey):
        raise HTTPException(400,"Confirm an eligible policy and department")
    selected=[r for r in rows if r["key"]==payload.policyKey]
    if len(selected)!=1:
        raise HTTPException(404,"Policy no longer eligible")
    match=[r for r in records if "policy:"+str(r.get("policy_id"))==payload.policyKey]
    if len(match)!=1: raise HTTPException(409,"Policy no longer uniquely identified")
    try:
        ivr_number, suffix_removed=prepare_policy_number(selected[0]["carrier"],match[0].get("number"),authoritative_state=match[0].get("policy_state"),confirmed_state=payload.policyState)
    except PolicyInputError as exc: raise HTTPException(409,str(exc)) from None
    if payload.action=="start":
        return _start_call(payload, selected[0], records, caller=caller, transfer=transfer, line=find_line(selected[0]["carrier"],lines))
    return {"ok":True,"dryRun":True,"policy":selected[0],"department":DEPARTMENTS[payload.department],"ivrPolicyMasked":"••••"+ivr_number[-4:],"waSuffixRemoved":suffix_removed}

# Live calling is OFF by default. Do not add arbitrary browser-supplied numbers:
# the outbound line comes from configuration, the carrier from the list admins
# keep in the hub, and the transfer goes to
# the number an admin saved for the signed-in person. No API key or policy data
# in logs.
AGENT_WAIT = 300     # one call per person every five minutes
POLICY_WAIT = 900    # nobody repeats the same policy and department for fifteen
_placed = {}
def _setting(name):
    # Pasted values pick up spaces and quotes that nobody can see in Railway.
    return os.getenv(name,"").strip().strip("\"'").strip()

def _live_settings():
    """The call settings, and what is wrong with them. Never includes a value."""
    problems=[]
    def need(ok,name,hint):
        if not ok: problems.append(f"{name} "+(hint if _setting(name) else "is missing"))
    key=_setting("CBI_CARRIER_RETELL_API_KEY")
    from_number=us_number(_setting("CBI_CARRIER_RETELL_FROM"))
    agent=_setting("CBI_CARRIER_RETELL_AGENT")
    need(_setting("CBI_CARRIER_LIVE_ENABLED").lower()=="true","CBI_CARRIER_LIVE_ENABLED","is not set to true")
    need(len(key)>=24,"CBI_CARRIER_RETELL_API_KEY","is too short to be a Retell key")
    need(from_number,"CBI_CARRIER_RETELL_FROM","is not a US phone number like +15095550100")
    need(re.fullmatch(r"agent_[a-zA-Z0-9]{5,80}",agent),"CBI_CARRIER_RETELL_AGENT","is not an agent ID starting with agent_")
    return (key,from_number,agent),problems

def _live_config():
    settings,problems=_live_settings()
    return None if problems else settings

def _start_call(payload, selected, records, *, caller, transfer, line):
    cfg=_live_config()
    if cfg is None:
        raise HTTPException(403,"Live carrier calls are not turned on")
    key,from_number,agent=cfg
    if not line or line["phone"]==from_number:
        raise HTTPException(403,"This carrier is not on your carrier list yet. Ask an admin to add it.")
    carrier,to=selected["carrier"],line["phone"]
    # Never fall back to somebody else's phone: the carrier would be handed to a
    # person who did not ask for the call.
    transfer=us_number(transfer)
    if not caller or not transfer or transfer in (from_number,to):
        raise HTTPException(409,"No transfer number is saved for you. Ask an admin to add it under Call Transcripts, Overview.")
    rows=[r for r in records if "policy:"+str(r.get("policy_id"))==selected["key"]]
    if len(rows)!=1: raise HTTPException(409,"Policy no longer uniquely identified")
    try:
        number,suffix_removed=prepare_policy_number(selected["carrier"],rows[0].get("number"),authoritative_state=rows[0].get("policy_state"),confirmed_state=payload.policyState)
    except PolicyInputError as exc: raise HTTPException(409,str(exc)) from None
    person=("person",caller.casefold())
    request=("policy",payload.customerId,selected["key"],payload.department)
    with _lock:
        now=time.monotonic()
        for k in [k for k,t in _placed.items() if now-t>=POLICY_WAIT]: del _placed[k]
        if person in _placed and now-_placed[person]<AGENT_WAIT:
            raise HTTPException(429,"You placed a carrier call less than five minutes ago. Wait for it to finish before placing another.")
        if request in _placed:
            raise HTTPException(429,"A call for this policy and department was placed in the last fifteen minutes.")
        _placed[person]=_placed[request]=now
    # Also covers a repeat click that lands after a restart.
    slot=int(time.time()//POLICY_WAIT)
    idempotency=hmac.new(key.encode(), f"{slot}:{caller.casefold()}:{payload.customerId}:{selected['key']}:{payload.department}".encode(),hashlib.sha256).hexdigest()
    import requests
    body={"from_number":from_number,"to_number":to,"override_agent_id":agent,
          "idempotency_key":idempotency,
          "retell_llm_dynamic_variables":{"policy_number":number,
              "department":DEPARTMENTS[payload.department],"ringcentral_number":transfer,
              "carrier_name":carrier,"policy_line":selected["line"],
              "ivr_route_instructions":route_instructions(carrier,to,payload.department)
                  +(f"\nThe agency's tip for this carrier's menu, to use only when the spoken option matches: {line['notes']}" if line.get("notes") else "")}}
    try:
        r=requests.post("https://api.retellai.com/v2/create-phone-call",json=body,
             headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"},
             timeout=(5,20),allow_redirects=False)
        if 400<=r.status_code<500:
            # Refused outright, so nothing was dialled and a retry is safe.
            with _lock:
                _placed.pop(person,None); _placed.pop(request,None)
            _log.warning("Retell refused a carrier call: HTTP %s",r.status_code)
            raise HTTPException(502,"Retell refused the call, so nothing was dialed. Ask an admin to check the Retell settings.")
        if not 200<=r.status_code<300:
            raise HTTPException(502,"Retell did not accept the call. Check Call History before another attempt.")
        result=r.json()
        cid=str(result.get("call_id",""))
        if not re.fullmatch(r"call_[a-zA-Z0-9_-]{10,100}",cid):
            raise HTTPException(502,"Call result unclear. Check Retell Call History before retrying.")
    except HTTPException: raise
    except Exception:
        raise HTTPException(502,"Call result unclear. Check Retell Call History before retrying.") from None
    _log.info("Carrier call %s placed by %s",cid,caller)
    return {"ok":True,"dryRun":False,"callId":cid,"status":"submitted","transferMasked":"••••"+transfer[-4:],
            "policy":selected,"department":DEPARTMENTS[payload.department]}


def _policy_scope():
    scope=os.getenv("CBI_CARRIER_WEB_SCOPE","pilot")
    # Customer names and identifiers belong in private environment configuration only.
    pairs={}
    for pair in os.getenv("CBI_CARRIER_WEB_APPROVED_CUSTOMERS","").split("|"):
        cid, sep, name=pair.partition(":")
        if sep and re.fullmatch(r"[0-9]{1,18}",cid.strip()): pairs[cid.strip()]=name.strip()
    return scope,pairs

def _check_request(request,identity,limit=LIMIT):
    # JSON plus a non-simple custom header blocks ordinary cross-site form submissions.
    if request.headers.get("x-cbi-carrier-request")!="1" or request.headers.get("sec-fetch-site") not in (None,"same-origin"):
        raise HTTPException(403,"Invalid request origin")
    now=time.monotonic()
    with _lock:
        q=_recent[identity]
        while q and q[0]<now-WINDOW: q.popleft()
        if len(q)>=limit: raise HTTPException(429,"Too many requests; wait a moment")
        q.append(now)

def register_portal(app, templates, get_db, get_signed_in_user, search, policies, transfer_number, carrier_lines, recent=None):
    """Registered separately from all transcript jobs. Writes nothing to the CRM,
    and to the database only each person's own recent calls."""
    def enabled():
        return os.getenv("CBI_CARRIER_PORTAL_ENABLED", "false").lower() == "true"
    def require_enabled():
        if not enabled(): raise HTTPException(404,"Carrier Connect is disabled")
    if templates is not None:
        templates.env.globals["carrier_connect_enabled"] = enabled()

    @app.get("/admin/carrier-connect",response_class=HTMLResponse)
    def carrier_page(request: Request, db=Depends(get_db)):
        user=get_signed_in_user(request,db)
        if not user:
            return RedirectResponse("/",status_code=303)
        require_enabled()
        scope,_=_policy_scope()
        recents=[]
        try:
            if recent: recents=recent.recall(db,user.username)
        except Exception:
            db.rollback(); _log.exception("Could not read recent carrier calls")
        response=HTMLResponse(templates.env.get_template("carrier_connect.html").render(request=request,scope=scope,departments=DEPARTMENTS,recents=recents,is_admin=getattr(request.state,"portal_role","")=="admin",live=bool(_live_config()),problems=_live_settings()[1] if getattr(request.state,"portal_role","")=="admin" else [],transfer=us_number(transfer_number(db,user.username))))
        response.headers["Cache-Control"]="no-store"
        return response

    @app.post("/api/carrier-connect/dashboard")
    def carrier_dashboard(payload: CarrierRequest, request: Request, db=Depends(get_db)):
        admin=get_signed_in_user(request,db)
        if not admin: raise HTTPException(401,"Not authenticated")
        require_enabled()
        typing=payload.action=="search"
        _check_request(request,("search:" if typing else "")+str(admin.username),SEARCH_LIMIT if typing else LIMIT)
        scope,approved=_policy_scope()
        try:
            data=dispatch(payload,search=search,policies=policies,scope=scope,approved=approved,
                          caller=str(admin.username),
                          transfer=transfer_number(db,admin.username) if payload.action=="start" else None,
                          lines=carrier_lines(db) if payload.action in ("search","lookup","start") else None)
        except HTTPException: raise
        except Exception:
            raise HTTPException(502,"AgencyZoom lookup unavailable") from None
        if recent and payload.action=="start":
            # The call is already on its way, so nothing here may look like a failure.
            try:
                recent.remember(db,admin.username,customer_id=payload.customerId,customer_name=" ".join(payload.customerName.split()) or "Customer",
                                policy_key=payload.policyKey,carrier=data["policy"]["carrier"],line=data["policy"]["line"],department=payload.department)
            except Exception:
                db.rollback(); _log.exception("Could not save a recent carrier call")
        return JSONResponse(data,headers={"Cache-Control":"no-store"})
