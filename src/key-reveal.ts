export interface KeyRevealElements {
  revealedInput: HTMLInputElement;
  revealButton: HTMLButtonElement;
  copyButton: HTMLButtonElement;
  note: HTMLElement;
}

export interface KeyRevealController {
  setKey(key: string | null): void;
  clear(): void;
  hasKey(): boolean;
}

export function createKeyReveal(elements: KeyRevealElements): KeyRevealController {
  const { revealedInput, revealButton, copyButton, note } = elements;
  let key: string | null = null;

  const reset = (): void => {
    revealedInput.hidden = true;
    revealedInput.value = '';
    revealButton.setAttribute('aria-pressed', 'false');
    revealButton.textContent = 'Mostrar clave';
    copyButton.textContent = 'Copiar clave';
    note.textContent = '';
  };

  const reveal = (show: boolean): void => {
    if (show) {
      if (!key) return;
      revealedInput.value = key;
      revealedInput.hidden = false;
      revealButton.setAttribute('aria-pressed', 'true');
      revealButton.textContent = 'Ocultar clave';
      revealedInput.focus();
      revealedInput.select();
    } else {
      revealedInput.hidden = true;
      revealedInput.value = '';
      revealButton.setAttribute('aria-pressed', 'false');
      revealButton.textContent = 'Mostrar clave';
      revealButton.focus();
    }
  };

  revealButton.addEventListener('click', () => {
    reveal(revealButton.getAttribute('aria-pressed') !== 'true');
  });

  copyButton.addEventListener('click', () => {
    if (!key) {
      note.textContent = 'La clave ya no está disponible en esta ventana.';
      return;
    }
    const copy = async (): Promise<void> => {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(key!);
    };
    copy().then(
      () => {
        note.textContent = 'Clave copiada al portapapeles.';
        copyButton.textContent = 'Copiada';
      },
      () => {
        reveal(true);
        note.textContent =
          'No se pudo copiar automáticamente. La clave está seleccionada: cópiala con Ctrl+C.';
      },
    );
  });

  return {
    setKey(nextKey: string | null): void {
      key = nextKey;
      reset();
    },
    clear(): void {
      key = null;
      reset();
    },
    hasKey(): boolean {
      return key !== null;
    },
  };
}
