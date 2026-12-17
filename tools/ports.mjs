// Puertos para los simuladores y las pruebas. Con port 0 el sistema elige uno libre, pero en Windows el rango
// dinámico puede empezar en 1024 y tocar uno que fetch rechaza ("bad port": 6000, 10080…), y la prueba fallaba a veces.
import net from 'node:net';

// Lista del estándar Fetch (https://fetch.spec.whatwg.org/#port-blocking), la misma que aplica Node.
export const BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110,
  111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);

// Hace escuchar a `server` en `port`; con 0, en uno libre que fetch acepte. Devuelve el puerto.
export async function listen(server, port = 0, host = '127.0.0.1') {
  for (;;) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const chosen = server.address().port;
    if (port || !BLOCKED_PORTS.has(chosen)) return chosen;
    await new Promise((resolve) => server.close(resolve));
  }
}

// Un puerto libre que fetch acepte, para pasárselo a otro proceso (el servidor del sitio en las pruebas).
export async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
