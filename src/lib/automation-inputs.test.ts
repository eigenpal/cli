import { describe, expect, test } from 'bun:test';
import { fieldsFromJsonSchema, inputTypeLabel } from './automation-inputs';

describe('inputs from a JSON Schema', () => {
  test('a nullable string reads the same from zod and from a type list', () => {
    const fields = fieldsFromJsonSchema({
      type: 'object',
      properties: {
        supplierVatId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        tier: { type: ['string', 'null'], enum: ['a', 'b', null] },
      },
      required: ['supplierVatId'],
    });
    expect(fields.map(inputTypeLabel)).toEqual(['string|null', 'enum: a|b|null']);
    expect(fields.map((f) => f.required)).toEqual([true, false]);
  });

  test('a file() input is a file; anything without one type is an object', () => {
    const fields = fieldsFromJsonSchema({
      type: 'object',
      properties: {
        document: { 'x-eigenpal-type': 'file', description: 'The loan PDF' },
        limit: { type: 'number' },
        meta: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
      required: ['document'],
    });
    expect(fields).toEqual([
      { name: 'document', type: 'file', required: true, description: 'The loan PDF' },
      { name: 'limit', type: 'number', required: false },
      { name: 'meta', type: 'object', required: false },
    ]);
    expect(fieldsFromJsonSchema(null)).toEqual([]);
  });
});
