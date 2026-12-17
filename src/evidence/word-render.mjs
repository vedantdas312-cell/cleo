// One document per process. LibreOffice runs inside WebAssembly with an in-memory
// filesystem, no host mounts, no system fonts and a fixed 1 GiB linear memory.
// Avoid convertDocument(), which would launch a separate unrestricted subprocess.
import { readFileSync, writeFileSync } from 'node:fs';
import { createConverter } from '@matbee/libreoffice-converter';
import loader from '@matbee/libreoffice-converter/wasm/loader';

try {
  const wasmMemory = new WebAssembly.Memory({ initial: 16384, maximum: 16384, shared: true });
  // The converter initializes LibreOfficeKit itself. Starting the standalone
  // main program as well races its initialization and can stall font loading.
  const wasmLoader = { createModule: options => loader.createModule({ ...options, wasmMemory, noInitialRun: true }) };
  const writer = await createConverter({ wasmLoader, includeSystemFonts: false });
  const result = await writer.convert(readFileSync(process.argv[2]), { outputFormat: 'pdf' }, 'input.docx');
  const bytes = Buffer.from(result.data);
  if (bytes.length > 64 * 1024 * 1024 || bytes.toString('ascii', 0, 5) !== '%PDF-') process.exit(1);
  writeFileSync(process.argv[3], bytes, { flag: 'wx', mode: 0o600 });
  process.exit(0);
} catch {
  // Library exceptions may contain document text.
  process.exit(1);
}
