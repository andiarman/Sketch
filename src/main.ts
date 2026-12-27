import './styles/main.css';
import { SketchApp } from './ui/app';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

const root = document.getElementById('app');
if (root) {
  const app = new SketchApp(root);
  void app.init();
}
