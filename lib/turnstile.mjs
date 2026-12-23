// Turnstile de Cloudflare (opcional): comprueba que quien pide una vista previa o escribe por el formulario de contacto
// es una persona. Se activa con TURNSTILE_SITE_KEY y TURNSTILE_SECRET_KEY; sin las dos, no se carga nada en las páginas.
// Se suma al pase, al campo trampa y a los límites por conexión, que siguen siempre.
export function turnstileConfig(env = process.env) {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  return siteKey && secret ? { siteKey, secret } : null;
}
// TURNSTILE_API: solo para pruebas.
const verifyUrl = () =>
  process.env.TURNSTILE_API?.trim() || 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_MAX = 2048;
const BAD_TOKEN = ['missing-input-response', 'invalid-input-response', 'timeout-or-duplicate'];
export const TURNSTILE_ERROR = {
  code: 'turnstile',
  error:
    'No pudimos comprobar que eres una persona. Recarga la página e inténtalo de nuevo; si usas un bloqueador de anuncios, desactívalo en este sitio.'
};

// Pregunta a Cloudflare por un token. Sin mandar la dirección del visitante (es opcional).
async function verify(secret, token) {
  const response = await fetch(verifyUrl(), {
    method: 'POST',
    body: new URLSearchParams({ secret, response: token }),
    signal: AbortSignal.timeout(10_000)
  });
  return response.json();
}
// Un envío sin comprobación puede ser un programa, un bloqueador… o que Cloudflare está caído y no cargó en la página.
// Se mira si responde, como mucho una vez por minuto.
let lastProbe = { at: 0, up: null };
function cloudflareUp(secret) {
  if (Date.now() - lastProbe.at >= 60_000)
    lastProbe = {
      at: Date.now(),
      up: verify(secret, '').then(
        () => true,
        (error) => {
          console.error('Turnstile: Cloudflare no responde, se deja pasar sin comprobar. ' + error.message);
          return false;
        }
      )
    };
  return lastProbe.up;
}
// false solo si la comprobación falta o es falsa. Si Cloudflare no responde o la clave secreta está mal, deja pasar y
// lo avisa en la consola: un problema nuestro no puede dejar a todos los clientes sin crear ni escribir. Una clave de
// sitio o un dominio mal puestos no se notan desde aquí: al activarlo hay que probar un envío (ver README).
export async function passesTurnstile(request) {
  const config = turnstileConfig();
  if (!config) return true;
  const token = String(request.headers['x-amiguito-turnstile'] || '');
  if (!token || token.length > TOKEN_MAX) return !(await cloudflareUp(config.secret));
  try {
    const result = await verify(config.secret, token);
    if (result.success === true) return true;
    const codes = Array.isArray(result['error-codes']) ? result['error-codes'] : [];
    if (codes.some((code) => BAD_TOKEN.includes(code))) return false;
    console.error('Turnstile: no se pudo comprobar, se deja pasar. ' + codes.join(', '));
  } catch (error) {
    console.error('Turnstile: no respondió, se deja pasar. ' + error.message);
  }
  return true;
}
