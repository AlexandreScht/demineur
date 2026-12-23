import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { toast } from 'sonner';
import { copyText } from '../src/utils/clipboard.ts';

// DOM minimal : ce que le repli touche (textarea, sélection, execCommand, focus).
let copied, attached, refocused, exec;
const toastError = mock.method(toast, 'error', () => {});

const setClipboard = (clipboard) =>
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: clipboard ? { clipboard } : {} });

beforeEach(() => {
  copied = null; attached = []; refocused = 0; exec = () => true;
  toastError.mock.resetCalls();
  setClipboard(null);
  let selected = null;
  globalThis.document = {
    activeElement: { focus: () => { refocused++; } },
    body: { appendChild: (el) => attached.push(el) },
    createElement: (tag) => {
      assert.equal(tag, 'textarea');
      const el = {
        value: '', style: {},
        focus() {}, select() {},
        setSelectionRange(a, b) { selected = el.value.slice(a, b); },
        remove() { attached.splice(attached.indexOf(el), 1); },
      };
      return el;
    },
    execCommand: (command) => {
      assert.equal(command, 'copy');
      assert.equal(attached.length, 1, 'textarea dans la page au moment de la copie');
      const ok = exec();
      if (ok) copied = selected;
      return ok;
    },
  };
});

test('HTTP (pas de navigator.clipboard) : repli textarea, puis page remise en état', async () => {
  assert.equal(await copyText('AB12'), true);
  assert.equal(copied, 'AB12');
  assert.equal(attached.length, 0);
  assert.equal(refocused, 1, 'focus rendu au bouton');
  assert.equal(toastError.mock.callCount(), 0);
});

test('contexte sécurisé : navigator.clipboard seul, sans toucher à la page', async () => {
  const written = [];
  setClipboard({ writeText: async (t) => { written.push(t); } });
  assert.equal(await copyText('Ada#X1Y2'), true);
  assert.deepEqual(written, ['Ada#X1Y2']);
  assert.equal(copied, null);
});

test('navigator.clipboard qui refuse : repli textarea', async () => {
  setClipboard({ writeText: async () => { throw new Error('NotAllowedError'); } });
  assert.equal(await copyText('AB12'), true);
  assert.equal(copied, 'AB12');
});

for (const [name, fail] of [['refuse', () => false], ['lève', () => { throw new Error('boom'); }]]) {
  test(`execCommand qui ${name} : false et message donnant le texte à recopier`, async () => {
    exec = fail;
    assert.equal(await copyText('AB12'), false);
    assert.equal(attached.length, 0);
    assert.equal(toastError.mock.callCount(), 1);
    assert.match(toastError.mock.calls[0].arguments[0], /Copie impossible.*AB12/);
  });
}
