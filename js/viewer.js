// Visor 3D (model-viewer): lo comparten la portada, el creador, Mi pedido y el panel.
// Copia propia de model-viewer 4.4.0 (bajada de ajax.googleapis.com). Relativa a este archivo: funciona igual en GitHub Pages.
const VIEWER_SCRIPT = new URL('../assets/vendor/model-viewer-4.4.0.min.js', import.meta.url).href;
let viewerLoading = null;
// Carga model-viewer una sola vez por página (la única copia de su dirección). Si falla, el siguiente intento
// vuelve a pedirlo.
// Cómo se mueve la figura: con el dedo en celular y tablet (sin rueda), con el mouse en el computador.
export const VIEWER_HINT = window.matchMedia('(pointer: coarse)').matches
  ? 'Desliza un dedo para girarlo. Con dos dedos, acércalo.'
  : 'Arrastra para girarlo. Con la rueda, acércalo.';
export function loadViewer() {
  if (customElements.get('model-viewer')) return Promise.resolve();
  viewerLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module';
    script.src = VIEWER_SCRIPT;
    script.onerror = () => {
      script.remove();
      viewerLoading = null;
      reject(new Error('No se pudo cargar el visor 3D.'));
    };
    document.head.append(script);
    customElements.whenDefined('model-viewer').then(resolve);
  });
  return viewerLoading;
}
// Un visor con sus atributos. Van como atributos y no como propiedades: el visor puede no estar cargado todavía.
export function createViewer(attributes) {
  const viewer = document.createElement('model-viewer');
  for (const [name, value] of Object.entries(attributes)) viewer.setAttribute(name, value);
  return viewer;
}
const PRINT_WHITE = [0.93, 0.92, 0.89, 1]; // blanco del creador y el panel
export const SAMPLE_WHITE = [0.88, 0.87, 0.83, 1]; // blanco algo más cálido de la portada y Mi pedido
// Guarda los colores originales de cada material para poder volver a ellos después de mostrarla en blanco.
export function viewerMaterials(viewer) {
  return ((viewer.model && viewer.model.materials) || []).map((material) => {
    const pbr = material.pbrMetallicRoughness;
    return {
      pbr,
      color: Array.from(pbr.baseColorFactor),
      metallic: pbr.metallicFactor,
      roughness: pbr.roughnessFactor,
      colorTexture: pbr.baseColorTexture ? pbr.baseColorTexture.texture : null,
      surfaceTexture: pbr.metallicRoughnessTexture ? pbr.metallicRoughnessTexture.texture : null
    };
  });
}
// En blanco (como se imprime) o con los colores del modelo generado.
export function paintMaterials(materials, white, whiteColor = PRINT_WHITE) {
  materials.forEach((entry) => {
    const { pbr } = entry;
    if (pbr.baseColorTexture) pbr.baseColorTexture.setTexture(white ? null : entry.colorTexture);
    if (pbr.metallicRoughnessTexture) pbr.metallicRoughnessTexture.setTexture(white ? null : entry.surfaceTexture);
    pbr.setBaseColorFactor(white ? whiteColor : entry.color);
    pbr.setMetallicFactor(white ? 0 : entry.metallic);
    pbr.setRoughnessFactor(white ? 0.82 : entry.roughness);
  });
}
