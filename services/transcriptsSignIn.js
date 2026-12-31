/* The transcripts service's cookies, which now live on this app's address. */
const COOKIES = ['access_token', 'cbi_hub'];

function clearTranscriptsSignIn(res) {
  for (const name of COOKIES) res.clearCookie(name, { path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
}

module.exports = { COOKIES, clearTranscriptsSignIn };
