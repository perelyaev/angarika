import * as React from 'react';
import { cn } from './cn.js';

/**
 * Сворачиваемый раздел на нативном `<details>`.
 *
 * Нативный элемент выбран намеренно: он работает без JavaScript, доступен с
 * клавиатуры и уже имеет правильную семантику (`summary` — кнопка). Поэтому
 * раскрытие не ломается ни при отключённом JS, ни при гидратации.
 */
export interface DisclosureProps extends Omit<
  React.HTMLAttributes<HTMLDetailsElement>,
  'onToggle' | 'open'
> {
  /** Заголовок-кнопка. Принимает строку или разметку. */
  readonly summary: React.ReactNode;
  /** Открыт по умолчанию. Управляемое состояние — через `open` + `onOpenChange`. */
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Нативное событие `toggle`; вызывается до внутренней обработки. */
  readonly onToggle?: React.ReactEventHandler<HTMLDetailsElement>;
  /** Дополнительный класс для `<summary>`. */
  readonly summaryClassName?: string;
}

export const Disclosure = React.forwardRef<HTMLDetailsElement, DisclosureProps>(function Disclosure(
  {
    summary,
    defaultOpen = false,
    open: controlled,
    onOpenChange,
    className,
    summaryClassName,
    children,
    onToggle,
    ...props
  },
  ref,
) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultOpen);
  const open = controlled ?? uncontrolled;
  const detailsRef = React.useRef<HTMLDetailsElement | null>(null);

  /**
   * В управляемом режиме браузер переключает `open` сам, а React не
   * возвращает его назад: `open={false}` на уже открытом `<details>` ничего
   * не делает. Поэтому после `toggle` возвращаем DOM к состоянию пропа.
   *
   * Возврат идёт в `requestAnimationFrame`: синхронно внутри обработчика
   * браузер ещё не закончил переключение и перезаписал бы наше значение.
   */
  React.useEffect(() => {
    if (controlled === undefined) return;
    const frame = requestAnimationFrame(() => {
      const element = detailsRef.current;
      if (element !== null && element.open !== controlled) element.open = controlled;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [controlled]);

  return (
    <details
      ref={(element) => {
        detailsRef.current = element;
        if (typeof ref === 'function') ref(element);
        else if (ref !== null) ref.current = element;
      }}
      open={open}
      className={cn('ui-disclosure', className)}
      onToggle={(event) => {
        onToggle?.(event);
        if (controlled !== undefined) return;
        setUncontrolled(event.currentTarget.open);
        onOpenChange?.(event.currentTarget.open);
      }}
      {...props}
    >
      <summary className={cn('ui-disclosure__summary', summaryClassName)}>{summary}</summary>
      <div className="ui-disclosure__content">{children}</div>
    </details>
  );
});

export interface SidebarNavItem {
  readonly href: string;
  readonly label: string;
  /** Подпись под ссылкой: краткое описание страницы. */
  readonly summary?: string;
}

export interface SidebarNavGroup {
  readonly title: string;
  readonly items: readonly SidebarNavItem[];
}

export interface SidebarNavProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
  readonly groups: readonly SidebarNavGroup[];
  /** Текущий путь: его группа раскрывается, ссылка получает `aria-current`. */
  readonly currentPath: string;
  /** Группа, которая всегда раскрыта (например, «Начать»). */
  readonly pinnedGroup?: string;
  readonly label?: string;
}

function isActive(item: SidebarNavItem, currentPath: string): boolean {
  if (item.href === currentPath) return true;
  // Раздел остаётся активным на вложенных страницах: /docs/learn/foo → /docs/learn.
  return item.href !== '/docs' && currentPath.startsWith(`${item.href}/`);
}

/**
 * Навигация по разделам: группы сворачиваются, открыта только группа текущей
 * страницы (плюс закреплённая).
 *
 * Компонент не знает ни URL документации, ни её структуры — группы приходят
 * снаружи. Так он остаётся общим примитивом, а не частью продуктовой вёрстки.
 */
export function SidebarNav({
  groups,
  currentPath,
  pinnedGroup,
  label = 'Навигация',
  className,
  ...props
}: SidebarNavProps): React.ReactElement {
  const activeGroup = groups.find((group) =>
    group.items.some((item) => isActive(item, currentPath)),
  );

  return (
    <nav className={cn('ui-sidebar-nav', className)} aria-label={label} {...props}>
      {groups.map((group) => {
        const isOpen = group.title === pinnedGroup || group === activeGroup;
        return (
          <Disclosure
            key={group.title}
            className="ui-sidebar-nav__group"
            summaryClassName="ui-sidebar-nav__title"
            summary={group.title}
            defaultOpen={isOpen}
          >
            <ul className="ui-sidebar-nav__list">
              {group.items.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    aria-current={item.href === currentPath ? 'page' : undefined}
                    title={item.summary}
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </Disclosure>
        );
      })}
    </nav>
  );
}
