// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FieldDiffList, RevisionDiffCard, SectionDiffList } from './RevisionDiff.js';

afterEach(() => {
  cleanup();
});

describe('RevisionDiff', () => {
  it('рисует полевые изменения: подпись, было и стало', () => {
    render(
      <FieldDiffList
        changes={[
          {
            name: 'heroLead',
            label: 'Главный текст',
            kind: 'changed',
            before: 'Старое',
            after: 'Новое',
          },
          {
            name: 'ctaLabel',
            label: 'Кнопка',
            kind: 'removed',
            before: 'Начать',
            after: undefined,
          },
        ]}
      />,
    );

    expect(screen.getByText('Главный текст')).toBeTruthy();
    expect(screen.getByText('Старое')).toBeTruthy();
    expect(screen.getByText('Новое')).toBeTruthy();
    expect(screen.getByText('изменено')).toBeTruthy();
    expect(screen.getByText('удалено')).toBeTruthy();
  });

  it('показывает пустое состояние и секции с позицией и полями', () => {
    render(<FieldDiffList changes={[]} emptyMessage="Совпадает с опубликованным" />);
    expect(screen.getByText('Совпадает с опубликованным')).toBeTruthy();
    cleanup();

    render(
      <SectionDiffList
        changes={[
          {
            nodeId: 'features',
            title: 'Возможности',
            kind: 'moved',
            fields: [],
            moved: { from: 3, to: 1 },
          },
          {
            nodeId: 'note',
            title: 'Заметка',
            kind: 'changed',
            fields: [
              { name: 'title', label: 'Заголовок', kind: 'changed', before: 'A', after: 'B' },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText('переставлено')).toBeTruthy();
    expect(screen.getByText('позиция 3 → 1')).toBeTruthy();
    expect(screen.getByText('Заголовок')).toBeTruthy();
  });

  it('карточка сравнения закрывается кнопкой', () => {
    let closed = false;
    render(
      <RevisionDiffCard
        title="Изменения"
        description="Сравнение с опубликованным"
        onClose={() => {
          closed = true;
        }}
      >
        <p>Тело</p>
      </RevisionDiffCard>,
    );
    screen.getByRole('button', { name: 'Скрыть сравнение' }).click();
    expect(closed).toBe(true);
  });
});
