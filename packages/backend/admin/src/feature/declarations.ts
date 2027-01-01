import {
  ADMIN_API_VERSION,
  defineAdminCommand,
  defineAdminResource,
  describeAdminCommand,
  validateResourceFields,
  validateResourceFilters,
  type AdminActor,
  type AdminCommandDefinition,
  type AdminManifest,
  type AdminNavigationItem,
  type AdminPanelDescriptor,
  type AdminResourceDefinition,
  type AdminResourcePanelDescriptor,
} from '../index.js';
import { isAdminRole } from './user-store.js';

/** Порядок панели, если он не задан явно. */
const DEFAULT_PANEL_ORDER = 100;

/** Опции панели-списка для read-only ресурса. */
export interface AdminResourcePanelOptions {
  /** id навигационной панели; по умолчанию id ресурса. */
  readonly id?: string;
  readonly title?: string;
  readonly description?: string;
  readonly order?: number;
  /** Read-команда выгрузки записей в JSON; кнопка появляется в консоли. */
  readonly exportCommand?: string;
  /** Мутирующая команда очистки старых записей; в консоли требует подтверждения. */
  readonly pruneCommand?: string;
}

export interface AdminDeclarationsOptions {
  /** Верхняя граница пароля для security-панели. */
  readonly maxPasswordLength: number;
}

/**
 * Реестр объявлений Admin: команды, панели и ресурсы. Валидирует форму,
 * дубли и ссылки панелей на команды; не знает о сессиях и HTTP.
 */
export class AdminDeclarations {
  readonly #commands = new Map<string, AdminCommandDefinition<unknown>>();
  readonly #panels = new Map<string, AdminPanelDescriptor>();
  readonly #resources = new Map<string, AdminResourceDefinition>();
  readonly #maxPasswordLength: number;

  constructor(options: AdminDeclarationsOptions) {
    this.#maxPasswordLength = options.maxPasswordLength;
  }

  /** Регистрирует команду; дубли и мутации без capability отклоняются. */
  registerCommand<Input, Output>(definition: AdminCommandDefinition<Input, Output>): void {
    defineAdminCommand(definition);
    // Fail-closed: мутация без capability стала бы доступна любой роли,
    // включая viewer. Для «публичных» чтений capability по-прежнему опционален.
    if (definition.mutates !== false && definition.capability === undefined) {
      throw new TypeError(`Admin: мутирующая команда ${definition.id} требует capability`);
    }
    if (this.#commands.has(definition.id)) {
      throw new TypeError(`Admin: команда ${definition.id} уже зарегистрирована`);
    }
    this.#commands.set(definition.id, definition);
  }

  /**
   * Проверяет, что панели ссылаются только на зарегистрированные команды.
   * Вызывается хостом после всех регистраций: строка-ссылка не должна
   * превращаться в молчаливо неработающую кнопку.
   */
  assertCommandWiring(): void {
    for (const panel of this.#panels.values()) {
      for (const commandId of panelCommandIds(panel)) {
        if (commandId.trim() === '') continue;
        if (!this.#commands.has(commandId)) {
          throw new TypeError(
            `Admin: панель ${panel.id} ссылается на незарегистрированную команду ${commandId}`,
          );
        }
      }
    }
  }

  /** Регистрирует read-only ресурс и его панель-список. */
  registerResource<Query, Item>(
    definition: AdminResourceDefinition<Query, Item>,
    options: AdminResourcePanelOptions = {},
  ): void {
    defineAdminResource(definition);
    if (this.#resources.has(definition.id)) {
      throw new TypeError(`Admin: ресурс ${definition.id} уже зарегистрирован`);
    }
    const panelId = options.id ?? definition.id;
    const description = options.description ?? definition.description;
    const panel: AdminResourcePanelDescriptor = {
      kind: 'resource',
      id: panelId,
      title: options.title ?? definition.title,
      ...(description === undefined ? {} : { description }),
      capability: definition.readCapability,
      order: options.order ?? 500,
      resource: definition.id,
      fields: definition.fields,
      filters: definition.filters ?? [],
      ...(options.exportCommand === undefined ? {} : { exportCommand: options.exportCommand }),
      ...(options.pruneCommand === undefined ? {} : { pruneCommand: options.pruneCommand }),
    };
    this.#resources.set(definition.id, definition);
    try {
      this.registerPanel(panel);
    } catch (error) {
      this.#resources.delete(definition.id);
      throw error;
    }
  }

  /** Регистрирует навигационную панель; отдаётся в манифесте по capability. */
  registerPanel(panel: AdminPanelDescriptor): void {
    if (!/^[a-z][A-Za-z0-9_-]*$/u.test(panel.id)) {
      throw new TypeError('Admin: id панели должен быть lowerCamel/kebab-идентификатором');
    }
    if (panel.title.trim() === '') throw new TypeError('Admin: title панели не может быть пустым');
    if (this.#panels.has(panel.id)) {
      throw new TypeError(`Admin: панель ${panel.id} уже зарегистрирована`);
    }
    if (panel.capability?.trim() === '') {
      throw new TypeError('Admin: capability панели не может быть пустой');
    }
    if (panel.kind === 'settings') {
      if (!this.#commands.has(panel.command)) {
        throw new TypeError(
          `Admin: панель ${panel.id} ссылается на незарегистрированную команду ${panel.command}`,
        );
      }
      if (panel.fields.length === 0) {
        throw new TypeError(`Admin: у settings-панели ${panel.id} нет полей`);
      }
      const keys = new Set<string>();
      for (const field of panel.fields) {
        if (keys.has(field.key)) {
          throw new TypeError(`Admin: поле ${field.key} повторяется в панели ${panel.id}`);
        }
        keys.add(field.key);
        if (field.label.trim() === '') {
          throw new TypeError(`Admin: поле ${field.key} должно иметь label`);
        }
      }
    }
    if (panel.kind === 'resource') {
      if (panel.resource.trim() === '') {
        throw new TypeError(`Admin: у resource-панели ${panel.id} пустой resource`);
      }
      validateResourceFields(panel.fields);
      validateResourceFilters(panel.filters);
      for (const commandId of [panel.exportCommand, panel.pruneCommand]) {
        if (commandId?.trim() === '') {
          throw new TypeError(`Admin: resource-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'security') {
      const policy = panel.policy;
      if (
        !Number.isSafeInteger(policy.minLength) ||
        policy.minLength < 8 ||
        policy.minLength > this.#maxPasswordLength
      ) {
        throw new TypeError(`Admin: у security-панели ${panel.id} некорректный policy.minLength`);
      }
      const commandIds: readonly string[] = [
        panel.commands.sessions,
        panel.commands.changePassword,
        panel.commands.revokeSession,
        panel.commands.logoutEverywhere,
      ];
      for (const commandId of commandIds) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: security-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'blocks' && panel.mediaCommand?.trim() === '') {
      throw new TypeError(`Admin: blocks-панель ${panel.id}: пустая mediaCommand`);
    }
    if (panel.kind === 'blocks' && panel.pagePreviewCommand?.trim() === '') {
      throw new TypeError(`Admin: blocks-панель ${panel.id}: пустая pagePreviewCommand`);
    }
    if (panel.kind === 'content' && panel.pagePreviewCommand?.trim() === '') {
      throw new TypeError(`Admin: content-панель ${panel.id}: пустая pagePreviewCommand`);
    }
    if (panel.kind === 'content' && panel.page !== undefined) {
      for (const commandId of [panel.page.publish, panel.page.list, panel.page.rollback]) {
        if (commandId.trim() === '') {
          throw new TypeError(
            `Admin: content-панель ${panel.id}: пустая команда публикации страницы`,
          );
        }
      }
    }
    if (panel.kind === 'users') {
      if (panel.roles.length === 0) {
        throw new TypeError(`Admin: users-панель ${panel.id}: пустой список ролей`);
      }
      for (const role of panel.roles) {
        if (!isAdminRole(role.value) || role.label.trim() === '') {
          throw new TypeError(`Admin: users-панель ${panel.id}: некорректная роль`);
        }
      }
      const commands: readonly string[] = [
        panel.commands.list,
        panel.commands.create,
        panel.commands.setRole,
        panel.commands.setDisabled,
        panel.commands.resetPassword,
      ];
      for (const commandId of commands) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: users-панель ${panel.id}: пустая команда`);
        }
      }
      if (!Number.isSafeInteger(panel.policy.minLength) || panel.policy.minLength < 8) {
        throw new TypeError(`Admin: users-панель ${panel.id}: некорректный policy.minLength`);
      }
    }
    if (panel.kind === 'media') {
      if (panel.accept.length === 0) {
        throw new TypeError(`Admin: у media-панели ${panel.id} пустой accept`);
      }
      for (const type of panel.accept) {
        if (!/^image\/[a-z0-9.+-]+$/u.test(type)) {
          throw new TypeError(`Admin: media-панель ${panel.id}: некорректный тип ${type}`);
        }
      }
      if (!Number.isSafeInteger(panel.maxBytes) || panel.maxBytes <= 0) {
        throw new TypeError(`Admin: media-панель ${panel.id}: maxBytes должен быть положительным`);
      }
      for (const commandId of [panel.commands.list, panel.commands.upload, panel.commands.delete]) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: media-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'content') {
      if (panel.model.trim() === '') {
        throw new TypeError(`Admin: у content-панели ${panel.id} пустой model`);
      }
      if (panel.fields.length === 0) {
        throw new TypeError(`Admin: у content-панели ${panel.id} нет полей`);
      }
      const keys = new Set<string>();
      for (const field of panel.fields) {
        if (field.key.trim() === '' || field.label.trim() === '') {
          throw new TypeError(`Admin: поле content-панели ${panel.id} должно иметь key и label`);
        }
        if (keys.has(field.key)) {
          throw new TypeError(`Admin: поле ${field.key} повторяется в панели ${panel.id}`);
        }
        keys.add(field.key);
        const kind: string = field.kind;
        if (kind !== 'text' && kind !== 'textarea') {
          throw new TypeError(`Admin: content-поле ${field.key} имеет неизвестный kind`);
        }
        if (!Number.isInteger(field.maxLength) || field.maxLength <= 0) {
          throw new TypeError(`Admin: content-поле ${field.key} должно иметь maxLength > 0`);
        }
      }
      const commandIds: readonly string[] = [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
      ];
      for (const commandId of commandIds) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: content-панель ${panel.id}: пустая команда`);
        }
      }
      if (panel.commands.cancelSchedule?.trim() === '') {
        throw new TypeError(`Admin: content-панель ${panel.id}: пустая команда отмены`);
      }
    }
    this.#panels.set(panel.id, panel);
  }

  command(id: string): AdminCommandDefinition<unknown> | undefined {
    return this.#commands.get(id);
  }

  resource(id: string): AdminResourceDefinition | undefined {
    return this.#resources.get(id);
  }

  commands(): Iterable<AdminCommandDefinition<unknown>> {
    return this.#commands.values();
  }

  panels(): Iterable<AdminPanelDescriptor> {
    return this.#panels.values();
  }

  resources(): Iterable<AdminResourceDefinition> {
    return this.#resources.values();
  }

  declaredCapabilities(): readonly string[] {
    const capabilities = new Set<string>();
    for (const panel of this.#panels.values()) {
      if (panel.capability !== undefined) capabilities.add(panel.capability);
    }
    for (const command of this.#commands.values()) {
      if (command.capability !== undefined) capabilities.add(command.capability);
    }
    for (const resource of this.#resources.values()) {
      capabilities.add(resource.readCapability);
    }
    return [...capabilities];
  }

  manifestFor(
    actor: AdminActor,
    can: (actor: AdminActor, capability: string | undefined) => boolean,
  ): AdminManifest {
    const visiblePanels = [...this.#panels.values()]
      .filter((panel) => can(actor, panel.capability))
      .sort(
        (left, right) => (left.order ?? DEFAULT_PANEL_ORDER) - (right.order ?? DEFAULT_PANEL_ORDER),
      );
    const navigation: AdminNavigationItem[] = visiblePanels.map((panel) => ({
      id: panel.id,
      title: panel.title,
      kind: panel.kind,
      order: panel.order ?? DEFAULT_PANEL_ORDER,
    }));
    const commands = [...this.#commands.values()]
      .filter((command) => can(actor, command.capability))
      .map((command) => describeAdminCommand(command));
    return {
      apiVersion: ADMIN_API_VERSION,
      actor,
      navigation,
      panels: visiblePanels,
      commands,
    };
  }
}

/** Все id команд, на которые ссылается панель. */
function panelCommandIds(panel: AdminPanelDescriptor): readonly string[] {
  switch (panel.kind) {
    case 'blocks':
      return [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
        ...(panel.mediaCommand === undefined ? [] : [panel.mediaCommand]),
        ...(panel.pagePreviewCommand === undefined ? [] : [panel.pagePreviewCommand]),
      ];
    case 'content':
      return [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
        ...(panel.pagePreviewCommand === undefined ? [] : [panel.pagePreviewCommand]),
        ...(panel.page === undefined
          ? []
          : [panel.page.publish, panel.page.list, panel.page.rollback]),
      ];
    case 'media':
      return [panel.commands.list, panel.commands.upload, panel.commands.delete];
    case 'security':
      return [
        panel.commands.changePassword,
        panel.commands.sessions,
        panel.commands.revokeSession,
        panel.commands.logoutEverywhere,
        ...(panel.commands.mfaStatus === undefined ? [] : [panel.commands.mfaStatus]),
        ...(panel.commands.mfaStart === undefined ? [] : [panel.commands.mfaStart]),
        ...(panel.commands.mfaConfirm === undefined ? [] : [panel.commands.mfaConfirm]),
        ...(panel.commands.mfaDisable === undefined ? [] : [panel.commands.mfaDisable]),
      ];
    case 'settings':
      return [panel.readCommand, panel.command];
    case 'users':
      return [
        panel.commands.list,
        panel.commands.create,
        panel.commands.setRole,
        panel.commands.setDisabled,
        panel.commands.resetPassword,
      ];
    case 'resource':
      return [
        ...(panel.exportCommand === undefined ? [] : [panel.exportCommand]),
        ...(panel.pruneCommand === undefined ? [] : [panel.pruneCommand]),
      ];
    case 'system':
      return [];
  }
}
