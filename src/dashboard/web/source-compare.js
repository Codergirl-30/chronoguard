// Align equal lines where possible; cap the work for large changed blocks.
export function alignSource(original, candidate) {
  const left = original.split(/\r?\n/);
  const right = candidate.split(/\r?\n/);
  const rows = [];
  const add = (a, b) => rows.push({
    original: a === null ? null : { number: a + 1, text: left[a] },
    candidate: b === null ? null : { number: b + 1, text: right[b] },
    changed: a === null || b === null || left[a] !== right[b]
  });
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length && left[i] === right[j]) add(i++, j++);
  let endI = left.length;
  let endJ = right.length;
  while (endI > i && endJ > j && left[endI - 1] === right[endJ - 1]) { endI--; endJ--; }

  const pairBlock = (fromI, toI, fromJ, toJ) => {
    for (let k = 0; k < Math.max(toI - fromI, toJ - fromJ); k++) {
      add(fromI + k < toI ? fromI + k : null, fromJ + k < toJ ? fromJ + k : null);
    }
  };
  const width = endJ - j + 1;
  const height = endI - i + 1;
  const alignmentLimited = width * height > 100_000;
  if (height === 1 || width === 1 || alignmentLimited) {
    pairBlock(i, endI, j, endJ);
  } else {
    const startI = i;
    const startJ = j;
    const scores = new Uint16Array(width * height);
    const at = (a, b) => (a - startI) * width + b - startJ;
    for (let a = endI - 1; a >= startI; a--) {
      for (let b = endJ - 1; b >= startJ; b--) {
        scores[at(a, b)] = left[a] === right[b] ? 1 + scores[at(a + 1, b + 1)] :
          Math.max(scores[at(a + 1, b)], scores[at(a, b + 1)]);
      }
    }
    let blockI = i;
    let blockJ = j;
    while (i < endI && j < endJ) {
      if (left[i] === right[j]) {
        pairBlock(blockI, i, blockJ, j);
        add(i++, j++);
        blockI = i;
        blockJ = j;
      } else if (scores[at(i + 1, j)] >= scores[at(i, j + 1)]) i++;
      else j++;
    }
    pairBlock(blockI, endI, blockJ, endJ);
  }
  for (let n = 0; endI + n < left.length; n++) add(endI + n, endJ + n);
  return { rows, alignmentLimited };
}
