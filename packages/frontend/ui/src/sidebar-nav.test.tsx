import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Disclosure, SidebarNav, type SidebarNavGroup } from './index.js';

afterEach(cleanup);

const GROUPS: readonly SidebarNavGroup[] = [
  {
    title: 'Начать',
    items: [
      { href: '/docs', label: 'Обзор', summary: 'Карта разделов' },
      { href: '/docs/getting-started', label: 'Быстрый старт' },
    ],
  },
  {
    title: 'Руководства',
    items: [
      { href: '/docs/routing', label: 'Маршруты' },
      { href: '/docs/queue', label: 'Очередь' },
    ],
  },
  {
    title: 'Устройство',
    items: [{ href: '/docs/approuter', label: 'IR и порты' }],
  },
];

describe('Disclosure', () => {
  it('рендерится как нативный details и работает без JS-обработчиков', () => {
    const { container } = render(<Disclosure summary="Раздел">Содержимое</Disclosure>);
    const details = container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(screen.getByText('Раздел').tagName).toBe('SUMMARY');
    expect(screen.getByText('Содержимое')).toBeTruthy();
  });

  it('defaultOpen раскрывает раздел', () => {
    const { container } = render(
      <Disclosure summary="Раздел" defaultOpen>
        Содержимое
      </Disclosure>,
    );
    expect(container.querySelector('details')?.open).toBe(true);
  });

  it('сообщает о переключении через onOpenChange', () => {
    const onOpenChange = vi.fn();
    const { container } = render(
      <Disclosure summary="Раздел" onOpenChange={onOpenChange}>
        Содержимое
      </Disclosure>,
    );
    const details = container.querySelector('details');
    if (details === null) throw new Error('details не отрендерился');
    // jsdom не переключает `open` сам: выставляем и шлём событие, как браузер.
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('управляемое состояние не меняется без родителя', async () => {
    const onOpenChange = vi.fn();
    const { container } = render(
      <Disclosure summary="Раздел" open={false} onOpenChange={onOpenChange}>
        Содержимое
      </Disclosure>,
    );
    const details = container.querySelector('details');
    if (details === null) throw new Error('details не отрендерился');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    // Родитель не обновил `open` — компонент возвращается к закрытому виду
    // в следующем кадре (синхронно браузер ещё переключает элемент).
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(container.querySelector('details')?.open).toBe(false);
  });
});

describe('SidebarNav', () => {
  it('раскрывает только группу текущей страницы', () => {
    const { container } = render(<SidebarNav groups={GROUPS} currentPath="/docs/routing" />);
    const details = [...container.querySelectorAll('details')];
    expect(details).toHaveLength(3);
    expect(details.map((element) => element.open)).toEqual([false, true, false]);
  });

  it('закреплённая группа раскрыта всегда', () => {
    const { container } = render(
      <SidebarNav groups={GROUPS} currentPath="/docs/routing" pinnedGroup="Начать" />,
    );
    const details = [...container.querySelectorAll('details')];
    expect(details.map((element) => element.open)).toEqual([true, true, false]);
  });

  it('помечает текущую ссылку aria-current="page"', () => {
    render(<SidebarNav groups={GROUPS} currentPath="/docs/routing" />);
    expect(screen.getByText('Маршруты').getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Очередь').getAttribute('aria-current')).toBeNull();
  });

  it('оставляет раздел активным на вложенной странице', () => {
    const { container } = render(<SidebarNav groups={GROUPS} currentPath="/docs/routing/nested" />);
    const details = [...container.querySelectorAll('details')];
    expect(details[1]?.open).toBe(true);
    // Вложенный путь не делает ссылку «текущей страницей»: она ведёт в раздел.
    expect(screen.getByText('Маршруты').getAttribute('aria-current')).toBeNull();
  });

  it('без совпадений все группы закрыты', () => {
    const { container } = render(<SidebarNav groups={GROUPS} currentPath="/blog" />);
    const details = [...container.querySelectorAll('details')];
    expect(details.every((element) => !element.open)).toBe(true);
  });

  it('подпись страницы уходит в title и не ломает разметку', () => {
    render(<SidebarNav groups={GROUPS} currentPath="/docs" />);
    expect(screen.getByText('Обзор').getAttribute('title')).toBe('Карта разделов');
    expect(screen.getByText('Обзор').getAttribute('aria-current')).toBe('page');
  });

  it('навигация имеет доступное имя', () => {
    render(<SidebarNav groups={GROUPS} currentPath="/docs" label="Документация" />);
    expect(screen.getByRole('navigation', { name: 'Документация' })).toBeTruthy();
  });
});
