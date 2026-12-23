// Tripo (API v3, https://developers.tripo3d.ai).
// - Vista previa: imagen a imagen. La foto principal (la de frente, o la primera) más una instrucción
//   (lib/prompts.mjs) dan una imagen 2D de la pieza en blanco. Es barata y rápida; se puede pedir otra con la misma
//   foto ya subida (again).
// - Al pagar (sin forma de pago, al reservar): el 3D se genera desde esa misma imagen (startModel), así se parece a lo que vio el cliente.
//   Pasados 7 días se sube la copia guardada en la reserva (uploadImage) y se pide desde ella.
// Las demás fotos y las indicaciones (cola, orejas…) no llegan a Tripo: quedan en la reserva para el taller.
//
// .env: TRIPO_API_KEY (obligatoria). Opcionales: TRIPO_MODEL (versión del modelo 3D), TRIPO_IMAGE_MODEL (modelo de
// imagen, por defecto el de Tripo) y TRIPO_API_BASE (solo para pruebas).
import { ProviderError, readJson, retryDelay, wait } from './shared.mjs';

const apiBase = () => (process.env.TRIPO_API_BASE || 'https://openapi.tripo3d.ai/v3').replace(/\/+$/, '');
const apiKey = () => process.env.TRIPO_API_KEY?.trim();
const model = () => process.env.TRIPO_MODEL?.trim() || 'v3.1-20260211';
const imageModel = () => process.env.TRIPO_IMAGE_MODEL?.trim() || undefined;

// Mensajes para el cliente según el código de error de Tripo. Los detalles técnicos van a la consola.
const BUSY = 'El servicio 3D está ocupado. Inténtalo de nuevo en unos minutos.';
const UNAVAILABLE = 'La vista previa no está disponible en este momento. Escríbenos y te ayudamos.';
function userMessageFor(code) {
  if (code === 2010) return UNAVAILABLE; // sin créditos
  if ([2, 1002].includes(code)) return UNAVAILABLE; // clave inválida
  if ([1007, 2000].includes(code)) return BUSY; // límite de solicitudes o de tareas simultáneas
  if (code === 2008) return 'El servicio 3D no aceptó estas fotos. Prueba con otras de tu mascota.';
  if ([2003, 2004].includes(code)) return 'Una de las fotos no se pudo leer. Prueba con otra en JPG o PNG.';
  return 'No se pudo crear la vista previa. Inténtalo de nuevo en unos minutos.';
}
function technicalNote(code) {
  if (code === 2010) return ' (SIN CRÉDITOS en la cuenta de Tripo)';
  if ([2, 1002].includes(code)) return ' (revisa TRIPO_API_KEY)';
  if (code === 2015) return ' (la versión TRIPO_MODEL ya no se acepta)';
  return '';
}

// Llama a la API con reintentos ante 429 (ocupado) y, en las consultas, ante errores del servicio.
// Hasta 5 intentos: el quinto (attempt 4) ya no reintenta, así que siempre devuelve o lanza.
async function call(path, { method = 'GET', json, form, retries = 4 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch(apiBase() + path, {
        method,
        headers: { authorization: 'Bearer ' + apiKey(), ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : form,
        signal: AbortSignal.timeout(90_000)
      });
    } catch (error) {
      // Sin respuesta (servicio caído, sin red o más de 90 s): el cliente recibe un mensaje en vez de un error 500.
      throw new ProviderError('Tripo ' + method + ' ' + path + ': sin respuesta · ' + error.message, {
        userMessage: BUSY
      });
    }
    // Ante un 5xx solo se repiten las consultas: un pedido de generación pudo crearse igual, y repetirlo se cobra dos veces.
    if ((response.status === 429 || (response.status >= 500 && method === 'GET')) && attempt < retries) {
      await wait(retryDelay(response, attempt));
      continue;
    }
    const result = await readJson(response);
    if (!response.ok || result.code !== 0) {
      const code = Number(result.code);
      throw new ProviderError(
        'Tripo ' +
          method +
          ' ' +
          path +
          ': código ' +
          result.code +
          ' · ' +
          (result.message || 'HTTP ' + response.status) +
          technicalNote(code),
        {
          status: response.status >= 400 ? response.status : 502,
          userMessage: userMessageFor(code),
          // Un 5xx es el servicio caído, traiga o no un código: sin él, alertShop avisa al taller si dura.
          code: response.status >= 500 ? undefined : code
        }
      );
    }
    return result.data;
  }
}

// photo.filename ya trae la extensión correcta (lib/previews.mjs lo arma con el tipo de la foto).
async function upload(photo) {
  const form = new FormData();
  form.append('file', photo.blob, photo.filename);
  const data = await call('/files', { method: 'POST', form });
  if (!data?.file_token) throw new ProviderError('Tripo /files no devolvió file_token');
  return data.file_token;
}

async function imageTask(fileToken, prompt) {
  const data = await call('/generation/image-to-image', {
    method: 'POST',
    json: { input: fileToken, prompt, output_format: 'png', ...(imageModel() && { model: imageModel() }) }
  });
  return { taskId: data.task_id, fileToken, mode: 'imagen' };
}

export const tripo = {
  id: 'tripo',
  name: 'Tripo',
  keyName: 'TRIPO_API_KEY',
  configured: () => Boolean(apiKey()),
  // Créditos según la tarifa publicada: imagen 5 (US$ 0,05); 3D sin colores 20 (US$ 0,20), porque la figura es blanca.
  creditsPerPreview: () => 5,
  creditsPerModel: () => 20,
  // Créditos disponibles en la cuenta (consulta, no crea ninguna tarea). Sin reintentos: si falla, el panel lo dice.
  async balance() {
    const balance = (await call('/account/balance', { retries: 0 }))?.balance;
    if (!Number.isFinite(balance)) throw new ProviderError('Tripo /account/balance no devolvió el saldo');
    return balance;
  },

  async start({ photos, prompt }) {
    const main = photos.find((photo) => photo.label === 'Front') || photos[0];
    return imageTask(await upload(main), prompt);
  },
  // Otra vista previa con la foto ya subida (el cliente cambió las opciones o no le gustó la anterior).
  again: ({ fileToken, prompt }) => imageTask(fileToken, prompt),
  // El 3D desde la imagen elegida: `input` es el id de su tarea o el file_token de la imagen subida. Tripo guarda
  // el resultado de la tarea 7 días; pasado eso responde el código 2006 y lib/orders.mjs sube su copia local.
  // Sin face_limit Tripo entrega ~1,5 millones de triángulos (42 MB); 300 mil se ven igual en el visor y sobran para
  // imprimir hasta 15 cm (~7 MB). Sin UV, porque la figura va sin textura. Ninguno de los dos cobra créditos extra.
  async startModel(input) {
    const data = await call('/generation/image-to-model', {
      method: 'POST',
      json: { input, model: model(), texture: false, pbr: false, face_limit: 300_000, export_uv: false }
    });
    return { taskId: data.task_id };
  },
  // Sube una imagen (PNG o JPG, hasta 20 MB) y devuelve su file_token.
  uploadImage: (blob, filename) => upload({ blob, filename }),

  async status(ref) {
    const data = await call('/tasks/' + encodeURIComponent(ref.taskId));
    const progress = Number(data.progress) || 0;
    switch (data.status) {
      case 'queued':
        return { state: 'waiting', progress };
      case 'running':
        return { state: 'generating', progress };
      case 'success': {
        const url = data.output?.generated_image_url || data.output?.model_url || data.output?.pbr_model_url;
        if (!url) return { state: 'failed', error: 'El servicio terminó, pero no entregó el resultado.' };
        return { state: 'done', url };
      }
      case 'failed':
      case 'cancelled':
      case 'banned':
      case 'expired':
        console.error(
          `Tripo: la tarea ${ref.taskId} terminó en "${data.status}"` +
            (data.error_code ? ` (código ${data.error_code})` : '') +
            (data.error_message ? ': ' + data.error_message : '')
        );
        return {
          state: 'failed',
          error: 'No pudimos crear la figura con estas fotos. Prueba con otras, con buena luz y la mascota completa.'
        };
      default:
        return { state: 'generating', progress }; // "unknown": se sigue esperando
    }
  }
};
