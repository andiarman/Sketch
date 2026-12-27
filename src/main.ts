import { initWasmCore } from './engine/wasmBridge';
import './styles/main.css';
import { SketchApp } from './ui/app';

void initWasmCore();

if ('serviceWorker' in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update())
      .catch(() => {});
  });
}

const root = document.getElementById('app');
if (root) {
  const app = new SketchApp(root);
  void app.init();
}
