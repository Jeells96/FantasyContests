import { lazy, type ComponentType } from 'react';

const RELOADED = 'fantasycontests.chunkReload';

/**
 * A screen loaded only when it is opened, so the app opens on less code.
 *
 * Each deploy renames the files, so a phone that opened the app before a
 * deploy can ask for a file that is gone. That is fixed by loading the app
 * again, once; a second failure is shown as an error rather than a loop.
 */
export function lazyPage<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const loaded = await load();
      try {
        sessionStorage.removeItem(RELOADED);
      } catch {
        // Storage refused: nothing to clear.
      }
      return loaded;
    } catch (error) {
      let tried = false;
      try {
        tried = sessionStorage.getItem(RELOADED) === '1';
        sessionStorage.setItem(RELOADED, '1');
      } catch {
        tried = true;
      }
      if (!tried) {
        window.location.reload();
        // Never resolves: the page is going away.
        return new Promise<{ default: T }>(() => undefined);
      }
      throw error;
    }
  });
}
