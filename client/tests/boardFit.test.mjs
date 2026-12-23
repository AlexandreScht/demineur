import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_CELL, MOBILE_CELL, MOBILE_GAP, MOBILE_PAD, PC_GAP, PC_MIN_CELL, PC_PAD, SCROLLBAR_ROOM,
  boardMaxWidth, gridHeight, mineBoardStyle, mobileBoardMaxWidth, MAX_CELL_LARGE, MOBILE_BOARD_QUERY,
} from '../src/utils/boardFit.ts';

// Plateau Démineur : sur PC les cases s'adaptent à la zone libre entre PC_MIN_CELL (28 px) et MAX_CELL (40 px) ; si la
// grille ne tient pas à 28 px, les cases restent à 28 px et le plateau défile dans sa zone. Sur mobile elles restent
// fixes à 30 px et le plateau défile. Présentation seule.

const src = rel => readFileSync(new URL(rel, import.meta.url), 'utf8');
const css = src('../src/app/globals.css');
const grid = src('../src/components/Grid.tsx');
const BORDER = 2; // bordures du plateau, gauche + droite (clientWidth ne les compte pas)

/** clientWidth d'un plateau PC dont les cases font `cell` px. */
const clientWidthFor = (cols, cell) => cols * cell + (cols - 1) * PC_GAP + 2 * PC_PAD;
/** Hauteur attendue d'une grille de cases `cell` px. */
const heightFor = (rows, cell) => rows * cell + (rows - 1) * PC_GAP;

test('cotes de PC : plancher 28 px, plafond 40 px, écart 4 px, marge interne 12 px', () => {
  assert.equal(PC_MIN_CELL, 28);
  assert.equal(MAX_CELL, 40);
  assert.equal(PC_GAP, 4);
  assert.equal(PC_PAD, 12);
  assert.equal(MOBILE_CELL, 30);
  assert.equal(MOBILE_GAP, 2);
  assert.equal(MOBILE_PAD, 6);
});

test('largeur maximale PC : cases de 40 px, écart de 4 px, marge interne de 12 px et bordures de 1 px', () => {
  assert.equal(boardMaxWidth(10), 10 * 40 + 9 * 4 + 24 + 2);
  assert.equal(boardMaxWidth(10), 462);
  assert.equal(boardMaxWidth(35), 1562);
  assert.equal(boardMaxWidth(0), 340); // avant l'arrivée de la grille
  // Le plafond est exactement la largeur d'un plateau à cases de MAX_CELL.
  for (const cols of [10, 16, 30, 35, 50]) assert.equal(boardMaxWidth(cols) - BORDER, clientWidthFor(cols, MAX_CELL));
});

test('plafond de largeur mobile inchangé (cases de 40 px, écart de 4 px, 40 px de marge)', () => {
  assert.equal(mobileBoardMaxWidth(10), 476);
  assert.equal(mobileBoardMaxWidth(35), 1576);
  assert.equal(mobileBoardMaxWidth(0), 340);
});

test('variables lues par le CSS : largeur, colonnes, lignes, plancher, écart, marge, réserve de barre', () => {
  const style = mineBoardStyle(30, 16);
  assert.equal(style['--board-w'], `${boardMaxWidth(30)}px`);
  assert.equal(style['--board-w-m'], `${mobileBoardMaxWidth(30)}px`);
  assert.equal(style['--cols'], 30);
  assert.equal(style['--rows'], 16);
  assert.equal(style['--cell-min'], '28px');
  assert.equal(style['--cell-min'], `${PC_MIN_CELL}px`);
  assert.equal(style['--gap'], `${PC_GAP}px`);
  assert.equal(style['--pad'], `${PC_PAD}px`);
  assert.equal(style['--sb-room'], `${SCROLLBAR_ROOM}px`);
  assert.equal(style.touchAction, 'pan-x pan-y');
});

test('grille vide : 1 × 1 pour que la largeur reste celle du plateau de chargement', () => {
  const style = mineBoardStyle(0, 0);
  assert.equal(style['--cols'], 1);
  assert.equal(style['--rows'], 1);
  assert.equal(style['--board-w'], '340px');
  assert.equal(style['--board-w-m'], '340px');
});

test('hauteur de grille mobile : cases fixes de 30 px, écart de 2 px, quelle que soit la largeur', () => {
  assert.equal(gridHeight(344, 30, 16, true), 16 * 30 + 15 * 2);
  assert.equal(gridHeight(1000, 30, 16, true), 16 * 30 + 15 * 2);
});

test('hauteur de grille PC : les cases remplissent la largeur, de 28 à 40 px, case carrée de largeur de piste', () => {
  for (const [cols, rows] of [[10, 10], [16, 16], [30, 16], [35, 20], [50, 30]]) {
    for (const cell of [28, 28.5, 30, 33.3, 36, 39.9, 40]) {
      const h = gridHeight(clientWidthFor(cols, cell), cols, rows, false);
      assert.ok(Math.abs(h - heightFor(rows, cell)) < 1e-9, `${cols}x${rows} à ${cell} px : ${h}`);
    }
  }
  // 10 × 10 au plafond : clientWidth 460 = 462 - 2 de bordure ; case de 40 px.
  assert.equal(gridHeight(boardMaxWidth(10) - BORDER, 10, 10, false), 10 * 40 + 9 * 4);
  // Extrême 35 × 20 sur un plateau de 1212 px (cases de 30 px) : 20 × 30 + 19 × 4.
  assert.equal(gridHeight(1210, 35, 20, false), 676);
});

test('hauteur de grille PC : jamais sous 28 px par case, le plateau défile', () => {
  const floor = heightFor(20, PC_MIN_CELL);
  assert.equal(floor, 20 * 28 + 19 * 4);
  // Plateau juste au plancher, un peu plus étroit, très étroit : la case reste à 28 px.
  assert.equal(gridHeight(clientWidthFor(35, PC_MIN_CELL), 35, 20, false), floor);
  assert.equal(gridHeight(clientWidthFor(35, PC_MIN_CELL) - 1, 35, 20, false), floor);
  assert.equal(gridHeight(300, 35, 20, false), floor);
  // Au plancher + barre verticale de plateau (jusqu'à SCROLLBAR_ROOM de large en plus) : les cases grossissent à peine.
  const withBar = gridHeight(clientWidthFor(35, PC_MIN_CELL) + SCROLLBAR_ROOM - 10, 35, 20, false);
  assert.ok(withBar >= floor && withBar < floor + 20 * 0.2, `${withBar}`);
});

test('hauteur de grille PC : la marge interne du CSS (--pad) est celle de gridHeight', () => {
  // Une marge de PC_PAD de chaque côté : en retirer 1 px de plus change la case de 1 / (2 cols) px.
  const base = gridHeight(clientWidthFor(20, 31), 20, 12, false);
  assert.ok(Math.abs(base - heightFor(12, 31)) < 1e-9);
  assert.ok(gridHeight(clientWidthFor(20, 31) + 20, 20, 12, false) > base, 'plus large : cases plus grandes');
});

test('CSS PC : plancher, écart, marge et barre viennent des variables de boardFit.ts, pas de cote en dur', () => {
  const block = css.match(/\.mine-slot > \.mine-board \{([^}]*)\}/)?.[1] ?? '';
  assert.ok(block, 'bloc PC de .mine-board');
  assert.ok(block.includes('--cell: max(var(--cell-min), var(--fit));'), 'plancher : la case ne passe jamais sous --cell-min');
  assert.ok(block.includes('--chrome-x: calc(2 * var(--pad) + 2px);'), 'marges internes + 2 bordures de 1 px');
  assert.ok(block.includes('(var(--cols) - 1) * var(--gap) + var(--chrome-x) + var(--sb)'), 'largeur : cases + écarts + marges + barre');
  assert.ok(block.includes('--sb: clamp(0px, calc((var(--cell-min) - var(--fit)) * 10000), var(--sb-room));'), 'place de la barre sous le plancher');
  assert.ok(block.includes('--w: min(var(--board-w), 100cqw,'), 'largeur bornée par le plafond et la scène (au-delà : défilement x)');
  assert.ok(block.includes('max-height: 100%;'), 'hauteur bornée (sans retrait de minimap) par la zone libre (au-delà : défilement y)');
  assert.ok(!/\b4px\b|2\.5rem|\b40px\b|\b16px\b/.test(block), 'aucune cote de PC en dur dans le bloc');
  assert.ok(css.includes('.mine-board { width: min(var(--board-w), 100%); padding: var(--pad); }'), 'marge interne de PC');
  assert.ok(css.includes('.mine-board { width: min(var(--board-w-m), 100%); }'), 'largeur mobile inchangée');
});

test('Grid : pistes 1fr au plancher PC_MIN_CELL, écart PC_GAP, plateau aussi large que la grille (curseurs partenaires)', () => {
  assert.ok(grid.includes('`repeat(${cols}, minmax(${PC_MIN_CELL}px, 1fr))`'), 'pistes PC');
  assert.ok(grid.includes('`repeat(${cols}, ${MOBILE_CELL}px)`'), 'pistes mobile');
  assert.ok(grid.includes("`${cols * PC_MIN_CELL + (cols - 1) * PC_GAP}px`"), 'largeur mini du plateau de curseurs');
  assert.ok(grid.includes("isMobile ? 'max-content'"), 'mobile : largeur de la grille');
  // md:gap-x-1 = 0,25 rem = 4 px = PC_GAP ; md:gap-y-[4px] ; mobile 2 px = MOBILE_GAP.
  assert.equal(PC_GAP, 4);
  assert.ok(grid.includes('gap-x-[2px] gap-y-[2px] md:gap-x-1 md:gap-y-[4px]'), 'écarts mobile 2 px, PC 4 px');
  assert.equal(MOBILE_GAP, 2);
  assert.ok(grid.includes('"w-full min-h-0 aspect-square border rounded-md'), 'cases carrées');
  assert.ok(grid.includes('data-cell={`${x},${y}`}'), 'data-cell inchangé');
  assert.ok(grid.includes('data-pressed:bg-slate-600/90'), 'data-pressed inchangé');
  assert.ok(grid.includes('const Cell = memo(function Cell('), 'Cell mémoïsée');
});

test('plateaux Démineur (coop, Versus) : marge interne PC fournie par le CSS, hauteur d’Infini par gridHeight', () => {
  const page = src('../src/app/page.tsx');
  const versus = src('../src/components/versus/VersusGame.tsx');
  for (const [name, file] of [['page.tsx', page], ['VersusGame.tsx', versus]]) {
    const board = file.match(/className="[^"]*\bmine-board\b[^"]*"/)?.[0] ?? '';
    assert.ok(board, `${name} : plateau .mine-board`);
    assert.ok(board.includes('p-1.5') && !board.includes('md:p-5'), `${name} : p-1.5 mobile, marge PC = --pad`);
    assert.ok(file.includes('mineBoardStyle('), `${name} : variables de boardFit.ts`);
    assert.ok(/gridHeight\(\s*(boardRef\.current|board)\.clientWidth, /.test(file), `${name} : fenêtre de transition = gridHeight`);
    assert.ok(file.includes("overflowY: 'clip'") || file.includes('overflowY: "clip"'), `${name} : fenêtre verticale seule`);
  }
});

test('minimap : elle flotte au-dessus du plateau (taille inchangée), la page défile d’une marge qui dégage le coin bas-droit', () => {
  const block = css.match(/\.mine-slot > \.mine-board \{([^}]*)\}/)?.[1] ?? '';
  assert.ok(!/--band|--wmax|--fit-b|--fit-w|overview/.test(block), 'le plateau ne dépend plus de la minimap');
  assert.ok(block.includes('--fit: var(--fit-a);') && block.includes('max-height: 100%;'), 'taille de case et hauteur indépendantes de la minimap');
  const pcShell = css.match(/\.game-shell:has\(\.float-slot\), \.game-shell:has\(\.float-slot\):has\(\.overview\) \{([^}]*)\}/)?.[1] ?? '';
  const bottom = 1 + Number(pcShell.match(/--overview-bottom: calc\(max\(1rem, var\(--safe-bottom\)\) \+ ([\d.]+)rem\)/)?.[1]); // rem
  const padding = Number(pcShell.match(/--shell-pad: calc\(([\d.]+)rem \+ var\(--safe-bottom\)\)/)?.[1]); // rem
  assert.ok(Number.isFinite(bottom) && Number.isFinite(padding), 'bas de scène et minimap de PC');
  assert.ok(padding * 16 >= 16 + 48 + 4, `bande basse ${padding} rem`);
  assert.ok(bottom * 16 >= 16 + 48, 'minimap au-dessus du bouton réglages');
  const margin = 'margin-bottom: max(0px, calc(var(--overview-bottom) + var(--overview-h) + .25rem - var(--shell-pad)));';
  assert.equal(css.split(margin).length - 1, 2, 'marge de page sous la scène : PC et mobile');
  assert.ok(css.includes('.game-shell:has(.float-slot):has(.overview) {\n    margin-bottom'), 'PC : marge seulement si minimap affichée');
  assert.ok(!css.includes('var(--overview-h, 0px) - var(--shell-pad)'), '--overview-h sans repli : minimap fermée => 0 px');
  assert.ok(/max-width: 767px\) and \(min-height: 501px\) \{\s*\.game-shell:has\(\.float-slot\):has\(\.overview\) \{\s*--shell-pad: calc\(6rem/.test(css), 'mobile : même principe');
  // Au bas de la page, le bas du plateau (bande + marge) dépasse le haut de la minimap (bas + hauteur) d'au moins .25 rem.
  const reserve = src('../src/utils/overviewReserve.ts');
  assert.ok(reserve.includes("'--overview-h'") && !reserve.includes('--overview-w'), 'hauteur de la minimap publiée');
  // Chiffré (px, safe-bottom = 0) : bas de la minimap, bande basse du plateau et marge de page, PC et mobile.
  const mobileRoot = css.match(/@media \(max-width: 767px\) \{\s*:root \{([^}]*)\}/)?.[1] ?? '';
  const pcMedia = css.match(/@media \(min-width: 768px\) and \(min-height: 501px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
  const mobileShell = css.match(/max-width: 767px\) and \(min-height: 501px\) \{\s*\.game-shell:has\(\.float-slot\):has\(\.overview\) \{([^}]*)\}/)?.[1] ?? '';
  const re = /--overview-bottom: calc\(max\(1rem, var\(--safe-bottom\)\) \+ ([\d.]+)rem\)/;
  const cases = [
    ['PC', 16 * (1 + Number(pcMedia.match(re)?.[1])), 16 * Number(pcMedia.match(/--shell-pad: calc\(([\d.]+)rem/)?.[1]), 68, 72, 0],
    ['mobile', 16 * (1 + Number(mobileRoot.match(re)?.[1])), 16 * Number(mobileShell.match(/--shell-pad: calc\(([\d.]+)rem/)?.[1]), 96, 96, 4],
  ];
  for (const [name, ob, pad, expOb, expPad, extra] of cases) {
    assert.equal(ob, expOb, `${name} : --overview-bottom`);
    assert.equal(pad, expPad, `${name} : --shell-pad`);
    for (const H of [80, 120]) {
      const margin = Math.max(0, ob + H + 4 - pad);
      assert.equal(margin, H + extra, `${name}, H=${H} px : marge de page`);
      assert.ok(pad + margin >= ob + H + 4, `${name}, H=${H} px : bas du plateau au moins .25 rem au-dessus de la minimap`);
    }
  }
  assert.ok(/html::-webkit-scrollbar, body::-webkit-scrollbar \{ display: none; \}\s*html, body \{[^}]*scrollbar-width: none;/.test(css), 'html sans scrollbar (sinon 100cqw perd 15 px)');
  assert.ok(/min-height: 501px\) \{[^@]*\.game-shell:has\(\.float-slot\):has\(\.overview\) \.sticky \{ position: static; \}/.test(css), 'HUD collants neutralisés si minimap ouverte');
});

test('couleurs des cases du Démineur : celles d’avant Astra', () => {
  assert.ok(grid.includes('"bg-slate-700/80 hover:bg-slate-600/80 border-slate-500/40 '), 'case fermée');
  assert.ok(grid.includes('"bg-slate-800/70 border-slate-600/60 '), 'case ouverte');
  assert.ok(grid.includes('text-xs md:text-sm font-bold ${colors[cell.neighborCount ?? 0]}'), 'chiffres');
  assert.ok(!grid.includes('bg-(--tile)'), 'les variables --tile d’Astra ne servent plus au Démineur');
});

test('grand écran : cases jusqu’à 48 px à partir de 1600 × 900', () => {
  assert.equal(MAX_CELL_LARGE, 48);
  assert.equal(boardMaxWidth(10, MAX_CELL_LARGE), 10 * 48 + 9 * 4 + 24 + 2);
  assert.equal(mineBoardStyle(16, 16)['--board-w-xl'], `${boardMaxWidth(16, MAX_CELL_LARGE)}px`);
  assert.match(css, /@media \(min-width: 1600px\) and \(min-height: 900px\) \{\s*\.mine-board \{ --board-w: var\(--board-w-xl\) !important; \}/);
});

test('cases fixes : mobile et paysage tactile, même requête en JS et en CSS', () => {
  assert.equal(MOBILE_BOARD_QUERY, '(max-width: 767px), (pointer: coarse) and (max-height: 500px)');
  assert.ok(css.includes(`@media ${MOBILE_BOARD_QUERY} {`), 'centrage de la grille');
  assert.match(css, /\.mine-board \.game-board \{ width: max-content; margin-inline: auto; \}/);
  assert.match(css, /@media \(min-width: 768px\) and \(pointer: coarse\) and \(max-height: 500px\) \{\s*\.mine-board \{ width: min\(var\(--board-w-m\), 100%\); padding: 6px; \}/);
  assert.ok(grid.includes('window.matchMedia(MOBILE_BOARD_QUERY)'), 'Grid suit la même requête');
});

test('les deux plateaux (Démineur, Hexcells) laissent la minimap flotter, absente quand tout est visible', () => {
  for (const file of ['../src/app/page.tsx', '../src/components/HexGame.tsx', '../src/components/versus/VersusGame.tsx']) {
    assert.ok(src(file).includes('float-slot'), file);
  }
  for (const file of ['../src/components/MiniMap.tsx', '../src/components/HexMiniMap.tsx']) {
    assert.ok(src(file).includes('viewport.bw <= viewport.vw + 1 && viewport.bh <= viewport.vh + 1'), file);
  }
});
