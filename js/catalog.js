// Catálogo de tallas y precios: una sola fuente (data/catalog.json) para la portada, el estudio y el servidor.
// Se pide la primera vez que una página lo necesita: Mi pedido, el panel y la página 404 no lo descargan.
let catalogPromise = null;
export function loadCatalog() {
  catalogPromise ||= fetch('data/catalog.json').then((response) => {
    if (!response.ok) throw new Error('catálogo no disponible');
    return response.json();
  });
  return catalogPromise;
}
