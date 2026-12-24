import { describe, expect, it } from 'vitest';
import type { AdminBlockCatalogItem } from '@angarika/admin';
import type { PageDocument } from '@angarika/blocks';
import { diffFields, diffSections, formatValue } from './diff.js';

describe('diffFields', () => {
  it('находит изменённые, добавленные и удалённые поля с подписями', () => {
    const changes = diffFields(
      { heroLead: 'Старый текст', ctaLabel: 'Начать' },
      { heroLead: 'Новый текст', quickstartTitle: 'Быстро' },
      [
        { name: 'heroLead', label: 'Главный текст' },
        { name: 'ctaLabel', label: 'Кнопка' },
      ],
    );

    expect(changes.map((change) => [change.name, change.kind, change.label])).toEqual([
      ['ctaLabel', 'removed', 'Кнопка'],
      ['heroLead', 'changed', 'Главный текст'],
      ['quickstartTitle', 'added', 'quickstartTitle'],
    ]);
    expect(changes[1]?.before).toBe('Старый текст');
    expect(changes[1]?.after).toBe('Новый текст');
  });

  it('не считает изменением одинаковые объекты и не путает null с отсутствием', () => {
    expect(
      diffFields({ settings: { a: 1, b: [1, 2] } }, { settings: { a: 1, b: [1, 2] } }, []),
    ).toEqual([]);
    expect(diffFields({ value: null }, {}, [])).toEqual([
      { name: 'value', label: 'value', kind: 'removed', before: null, after: undefined },
    ]);
    expect(diffFields({ value: null }, { value: null }, [])).toEqual([]);
  });
});

describe('diffSections', () => {
  const catalog: readonly AdminBlockCatalogItem[] = [
    { type: 'page.stack', title: 'Стек', fields: [], defaultProps: {} },
    {
      type: 'section.features',
      title: 'Возможности',
      fields: [{ name: 'title', label: 'Заголовок', kind: 'text' }],
      defaultProps: { title: '' },
    },
    { type: 'section.note', title: 'Заметка', fields: [], defaultProps: {} },
  ];

  function documentOf(children: PageDocument['root']['children']): PageDocument {
    return {
      contractVersion: 1,
      revision: 1,
      root: { id: 'root', type: 'page.stack', props: {}, children: children ?? [] },
    };
  }

  it('описывает добавление, удаление, правку полей и перестановку', () => {
    const before = documentOf([
      { id: 'features', type: 'section.features', props: { title: 'Старое' } },
      { id: 'note', type: 'section.note', props: {} },
    ]);
    const after = documentOf([
      { id: 'note', type: 'section.note', props: {} },
      { id: 'features', type: 'section.features', props: { title: 'Новое' } },
      { id: 'extra', type: 'section.note', props: {} },
    ]);

    const changes = diffSections(before, after, catalog);
    expect(changes.map((change) => [change.nodeId, change.kind])).toEqual([
      ['note', 'moved'],
      ['features', 'changed'],
      ['extra', 'added'],
    ]);
    expect(changes[0]?.moved).toEqual({ from: 2, to: 1 });
    expect(changes[1]?.fields).toEqual([
      {
        name: 'title',
        label: 'Заголовок',
        kind: 'changed',
        before: 'Старое',
        after: 'Новое',
      },
    ]);
    expect(changes[1]?.moved).toEqual({ from: 1, to: 2 });

    const removed = diffSections(
      after,
      documentOf([{ id: 'note', type: 'section.note', props: {} }]),
      catalog,
    );
    expect(removed.map((change) => [change.nodeId, change.kind])).toEqual([
      ['features', 'removed'],
      ['extra', 'removed'],
    ]);
  });

  it('возвращает пустой список для одинаковых документов', () => {
    const document = documentOf([
      { id: 'features', type: 'section.features', props: { title: 'Одно' } },
    ]);
    expect(diffSections(document, document, catalog)).toEqual([]);
  });
});

describe('formatValue', () => {
  it('показывает значения и обрезает длинные строки', () => {
    expect(formatValue('текст')).toBe('текст');
    expect(formatValue(42)).toBe('42');
    expect(formatValue(false)).toBe('false');
    expect(formatValue(null)).toBe('null');
    expect(formatValue(undefined)).toBe('—');
    expect(formatValue({ a: 1 })).toBe('{"a":1}');
    expect(formatValue('x'.repeat(200), 10)).toBe('xxxxxxxxx…');
  });
});
