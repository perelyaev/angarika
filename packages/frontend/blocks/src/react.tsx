import { createElement, Fragment, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server';
import {
  BlockRegistry,
  validatePageDocument,
  type BlockDefinition,
  type BlockNode,
  type BlockValidationOptions,
  type BlockValidationResult,
  type PageDocument,
} from './index.js';

export {
  DEFAULT_ISLAND_PROPS_BYTES,
  defineIsland,
  type IslandComponent,
  type IslandDefinition,
} from './island.js';

export interface ReactBlockKit {
  readonly registry: BlockRegistry;
  /** Регистрирует контракт блока и его React-компонент. */
  register<Props>(definition: BlockDefinition<Props>, component: ComponentType<Props>): this;
  types(): readonly string[];
  /** Возвращает React-дерево для SSR или вложенного рендера. */
  render(document: PageDocument): ReactNode;
  renderToStaticMarkup(document: PageDocument): string;
  validate(input: unknown, options?: BlockValidationOptions): Promise<BlockValidationResult>;
}

/**
 * React-адаптер контракта блоков. Контракт и валидатор остаются в корне
 * `@angarika/blocks`; этот подпуть добавляет только резолв type → компонент.
 */
export function createReactBlockKit(): ReactBlockKit {
  const registry = new BlockRegistry();
  const components = new Map<string, ComponentType<Record<string, unknown>>>();
  const kit: ReactBlockKit = {
    registry,
    register<Props>(
      definition: BlockDefinition<Props>,
      component: ComponentType<Props>,
    ): ReactBlockKit {
      registry.register(definition);
      components.set(
        definition.type,
        component as unknown as ComponentType<Record<string, unknown>>,
      );
      return kit;
    },
    types(): readonly string[] {
      return registry.types();
    },
    render(document: PageDocument): ReactNode {
      return renderNode(document.root, components);
    },
    renderToStaticMarkup(document: PageDocument): string {
      return renderMarkup(kit.render(document));
    },
    validate(input: unknown, options: BlockValidationOptions = {}): Promise<BlockValidationResult> {
      return validatePageDocument(input, registry, options);
    },
  };
  return kit;
}

function renderNode(
  node: BlockNode,
  components: ReadonlyMap<string, ComponentType<Record<string, unknown>>>,
): ReactNode {
  const Component = components.get(node.type);
  if (Component === undefined) {
    return createElement(
      'div',
      {
        'data-block-unknown': node.type,
        role: 'note',
      },
      `Неизвестный блок: ${node.type}`,
    );
  }
  const props: Record<string, unknown> = { ...node.props };
  if (node.children !== undefined) {
    props.children = node.children.map((child) =>
      createElement(Fragment, { key: child.id }, renderNode(child, components)),
    );
  }
  if (node.slots !== undefined) {
    props.slots = Object.fromEntries(
      Object.entries(node.slots).map(([name, nodes]) => [
        name,
        nodes.map((child) =>
          createElement(Fragment, { key: child.id }, renderNode(child, components)),
        ),
      ]),
    );
  }
  return createElement(Component, props);
}
