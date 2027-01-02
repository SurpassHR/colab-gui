import type { Message } from '../../types';
import type { templateZh } from '../zh/template';

export const templateEn: Record<keyof typeof templateZh, Message> = {
  'templateWindow.title': 'Template Editor',
  'templateWindow.loading': 'Loading template…',
  'templateWindow.missingId': 'Missing template ID; cannot open the editor.',
  'templateWindow.notFound': 'Template not found: {id}',
  'templateWindow.loadFailed': 'Failed to load template: {message}',
  'templateWindow.save': 'Save',
  'templateWindow.saving': 'Saving…',
  'templateWindow.saved': 'Saved',
  'templateWindow.reload': 'Reload',
  'templateWindow.format': 'Format',
  'templateWindow.unsaved': 'Unsaved changes',
  'templateWindow.invalidJson': 'Invalid JSON: {message}',
  'templateWindow.invalidTemplate': 'Template JSON must be an object',
  'templateWindow.idMismatch': 'Template id mismatch: {id} (expected {expected})',
  'templateWindow.invalidSchemaVersion': 'schemaVersion must be 1',
  'templateWindow.missingName': 'Template is missing name',
  'templateWindow.missingStartScript': 'Template is missing lifecycle.startScript',
  'templateWindow.saveFailed': 'Failed to save: {message}',
  'templateWindow.saveShortcut': 'Save ({shortcut})',
  'templateWindow.parseError': 'Fix the JSON syntax error before saving',
  'templateCard.editHint': 'Click to edit template',
  'templateCard.editTitle': 'Edit template',
};
