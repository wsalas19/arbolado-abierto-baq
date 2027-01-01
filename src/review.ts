import '@fontsource-variable/fraunces';
import '@fontsource-variable/inter';
import './landing.css';
import './panel.css';
import { initModerationPanel, type ModerationController } from './moderation-panel';
import {
  PanelApiError,
  byId,
  getSession,
  logout,
  redirectToLogin,
  roleLabel,
  setStatus,
  type SessionInfo,
} from './panel-common';
import { initTheme } from './theme';

const moderationRoot = byId<HTMLElement>('moderation-root');
const reviewStatus = byId<HTMLParagraphElement>('review-status');
const sessionBox = byId<HTMLDivElement>('session-box');
const sessionLabel = byId<HTMLSpanElement>('session-label');
const sessionRole = byId<HTMLSpanElement>('session-role');
const logoutButton = byId<HTMLButtonElement>('logout-button');

let moderation: ModerationController | null = null;

function showSession(session: SessionInfo): void {
  sessionLabel.textContent = session.label;
  sessionRole.textContent = roleLabel(session.role);
  sessionBox.hidden = false;
}

function startPanel(session: SessionInfo): void {
  if (session.role !== 'admin' && session.role !== 'reviewer') {
    redirectToLogin();
    return;
  }
  showSession(session);
  const match = /^#aporte=(.+)$/.exec(window.location.hash);
  let initialSelectedId: string | null = null;
  if (match) {
    try {
      initialSelectedId = decodeURIComponent(match[1]);
    } catch {
      initialSelectedId = match[1];
    }
  }
  moderation = initModerationPanel({
    root: moderationRoot,
    session,
    initialSelectedId,
    syncHash: true,
  });
}

async function boot(): Promise<void> {
  initTheme();
  logoutButton.addEventListener('click', () => {
    void logout();
  });
  try {
    const session = await getSession();
    if (!session) {
      redirectToLogin();
      return;
    }
    startPanel(session);
  } catch (error) {
    setStatus(
      reviewStatus,
      error instanceof PanelApiError ? error.message : 'No se pudo comprobar la sesión.',
      'error',
    );
  }
}

void boot();
void moderation;
