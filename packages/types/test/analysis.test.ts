import { expect, test } from 'bun:test';
import type { z } from 'zod';

import { DrawingNoteZod, EntityAttributeZod, StoredPpmResultZod } from '../src/blueprint';
import { AnswerZod, BoundingBoxZod, StructuredAnswerZod } from '../src/drawing';

const savedAnswer = {
    text: 'The printed area is 12 m².',
    references: [{ blueprintId: 'sheet-1', entityId: null }],
    status: 'answered',
    clarificationQuestion: null,
    userProvidedInformation: [],
} satisfies z.infer<typeof AnswerZod>;

test('older notes and calibration records remain readable without invented evidence', () => {
    const note = { title: 'Area', content: savedAnswer.text };
    expect(DrawingNoteZod.parse(note)).toEqual(note);
    const scale = { message: 'No verified calibration.' };
    expect(StoredPpmResultZod.parse(scale)).toEqual(scale);
});

test('inferred attributes retain their evidence and cannot omit their source', () => {
    const attribute = { name: 'Room use', value: 'Bedroom', unit: null, evidence: 'Bed symbol' };
    expect(EntityAttributeZod.safeParse(attribute).success).toBe(false);
    const inferred = { ...attribute, source: 'inferred' } satisfies z.infer<typeof EntityAttributeZod>;
    expect(EntityAttributeZod.parse(inferred)).toEqual(inferred);
});

test('stored answers keep plain text and references when presentation is absent or unsupported', () => {
    expect(AnswerZod.parse(savedAnswer)).toEqual(savedAnswer);
    expect(AnswerZod.parse({ ...savedAnswer, presentation: { version: 2, blocks: [] } })).toEqual({ ...savedAnswer, presentation: null });
});

test('generated answers require a valid presentation and two suggested prompts', () => {
    const presentation = { version: 1, blocks: [{ type: 'text', text: savedAnswer.text }] } satisfies z.infer<typeof StructuredAnswerZod>['presentation'];
    const suggestedPrompts = ['Show the area label.', 'Which unit is used?'];
    const answer = { ...savedAnswer, presentation, suggestedPrompts };
    expect(StructuredAnswerZod.parse(answer)).toEqual(answer);
    expect(StructuredAnswerZod.safeParse({ ...savedAnswer, suggestedPrompts }).success).toBe(false);
    expect(StructuredAnswerZod.safeParse({ ...savedAnswer, presentation }).success).toBe(false);
    expect(StructuredAnswerZod.safeParse({ ...answer, suggestedPrompts: ['Show the label.'] }).success).toBe(false);
    expect(StructuredAnswerZod.safeParse({ ...answer, presentation: { version: 1, blocks: [] } }).success).toBe(false);
});

test('localization coordinates must stay in the normalized full-page space', () => {
    expect(BoundingBoxZod.safeParse({ left: -0.1, top: 0, right: 0.8, bottom: 0.8 }).success).toBe(false);
    expect(BoundingBoxZod.safeParse({ left: 0, top: 0, right: 1.1, bottom: 0.8 }).success).toBe(false);
    expect(BoundingBoxZod.parse({ left: 0, top: 0, right: 1, bottom: 1 })).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
});
