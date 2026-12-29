import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './styles/themes.css';
import './styles/desktop.css';
import './styles/style-themes.css';
import './styles/style-kit-fx.css';
import './styles/journey.css';
import './styles/planner.css';
import './styles/video-themes.css';
import './styles/entry.css';
import './styles/ledger-polish.css';
import './styles/calculator.css';
import './styles/preferences-polish.css';
import './styles/itinerary-polish.css';
import './styles/budget.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);

if (import.meta.env.DEV) {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
} else {
  root.render(<App />);
}
