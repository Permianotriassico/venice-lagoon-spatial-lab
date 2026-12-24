import { createRoot } from 'react-dom/client';
import { Lab } from './core/lab';
import { App } from './ui/App';
import './ui/styles.css';

const lab = new Lab();
// 供浏览器控制台与自动化自检使用
(window as unknown as { __lab: Lab }).__lab = lab;

createRoot(document.getElementById('root')!).render(<App lab={lab} />);

import.meta.hot?.dispose(() => void lab.dispose());
