/* The Back button for the pages that share index.html.
 *
 * Moving between the forms, the fee agreement, e-signature and payments swaps
 * panels without loading a page, so the browser has to be told about each move
 * or Back would skip over them. Loaded last: it wraps the finished ST(). */
(function(){
  var PATHS = { fee: '/fee-agreement', esign: '/esign', pay: '/payments' };
  var show = window.ST, back = false;
  var pathFor = function(id){ return PATHS[id] || '/'; };
  var panel = document.querySelector('.fc.vis');
  var here = panel ? panel.id.slice(2) : 'auto', form = PATHS[here] ? 'auto' : here;

  function open(id){
    show(id);
    here = id;
    if(!PATHS[id]) form = id;
  }
  window.ST = function(id){
    var moved = id !== here;
    open(id);
    if(moved && !back) history.pushState({ tab: id, step: 1 }, '', pathFor(id));
  };
  // Called by the e-signature steps.
  window.navStep = function(step){
    var at = history.state || {};
    if(back || here !== 'esign' || at.step === step) return;
    history.pushState({ tab: 'esign', step: step }, '', '/esign');
  };
  function restore(state){
    back = true;
    try{
      if(state.tab !== here) open(state.tab);
      if(state.tab === 'esign' && window.showEsStep) window.showEsStep(state.step || 1);
    } finally { back = false; }
  }
  window.addEventListener('popstate', function(e){
    // No state: an address typed or followed by hand, such as a # link.
    if(e.state && e.state.tab && document.getElementById('f-' + e.state.tab)) restore(e.state);
  });

  // Returning here from another page, or refreshing: open what was open.
  var was = history.state;
  if(was && was.tab && document.getElementById('f-' + was.tab) && pathFor(was.tab) === location.pathname){
    back = true;
    try{ if(was.tab !== here) open(was.tab); } finally { back = false; }
  }
  history.replaceState({ tab: here, step: 1 }, '', location.pathname + location.search);

  // Going back to the forms must not reload the page and lose a half-filled one.
  ['nav-eo', 'nav-home'].forEach(function(id){
    var link = document.getElementById(id);
    if(link) link.addEventListener('click', function(e){
      if(e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault(); window.ST(form); window.scrollTo(0, 0);
    });
  });
})();
