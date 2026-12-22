import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useLangForThisPageOnly } from './v2/i18n';

useLangForThisPageOnly('en'); // this screen is not translated yet, so keep its log lines in English too

createRoot(document.getElementById('root')!).render(<App />);
