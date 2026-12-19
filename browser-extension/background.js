import { installWorker } from "./worker.js";
// Firefox exposes WebExtension APIs on `browser` and keeps `chrome` as an alias.
installWorker(globalThis.browser || globalThis.chrome);
