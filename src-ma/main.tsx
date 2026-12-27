import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import './styles.css';
import { MultiAgentWorkspace } from './components/MultiAgentWorkspace';
import { CustomSelectPortal } from './components/CustomSelectPortal';
import { useMaStore } from './store';
import type { MaEvent, MaTabState } from './types';

let root: Root | null = null;
let selectRoot: Root | null = null;

function mountMaWorkspace() {
  const host = document.getElementById('maReactRoot');
  if (host && !root) {
    host.classList.add('fp-tw-scope');
    root = createRoot(host);
    root.render(<MultiAgentWorkspace />);
    useMaStore.getState().syncFromHost();
  }

  if (!selectRoot && document.body) {
    let selHost = document.getElementById('fpCustomSelectRoot');
    if (!selHost) {
      selHost = document.createElement('div');
      selHost.id = 'fpCustomSelectRoot';
      document.body.appendChild(selHost);
    }
    selHost.classList.add('fp-tw-scope');
    selectRoot = createRoot(selHost);
    selectRoot.render(<CustomSelectPortal />);
  }
}

// Cầu nối để ui-multiagent.js đẩy dữ liệu sang Zustand tức thì (0ms polling)
window.__FP_MA_SYNC__ = () => {
  if (!root) mountMaWorkspace();
  useMaStore.getState().syncFromHost();
};

window.__FP_MA_SIGNAL__ = (ev: MaEvent, st: MaTabState) => {
  useMaStore.getState().pushEventSignal(ev, st);
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountMaWorkspace);
} else {
  mountMaWorkspace();
}
