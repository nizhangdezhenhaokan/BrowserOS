type IconNode = {
  tag: 'path' | 'polyline' | 'line'
  attributes: Record<string, string>
}

/** Shared by the web-page dialog and its React fallback; paths match the prototype. */
export const expertEvidenceIcons = {
  file: [
    {
      tag: 'path',
      attributes: {
        d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      },
    },
    { tag: 'polyline', attributes: { points: '14 2 14 8 20 8' } },
  ],
  chapter: [
    { tag: 'path', attributes: { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' } },
    {
      tag: 'path',
      attributes: {
        d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
      },
    },
  ],
  clause: [
    { tag: 'line', attributes: { x1: '8', y1: '6', x2: '21', y2: '6' } },
    { tag: 'line', attributes: { x1: '8', y1: '12', x2: '21', y2: '12' } },
    { tag: 'line', attributes: { x1: '8', y1: '18', x2: '21', y2: '18' } },
    { tag: 'line', attributes: { x1: '3', y1: '6', x2: '3.01', y2: '6' } },
    { tag: 'line', attributes: { x1: '3', y1: '12', x2: '3.01', y2: '12' } },
    { tag: 'line', attributes: { x1: '3', y1: '18', x2: '3.01', y2: '18' } },
  ],
} satisfies Record<string, IconNode[]>

export type ExpertEvidenceIconName = keyof typeof expertEvidenceIcons
