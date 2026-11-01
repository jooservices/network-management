import { expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { messageForError } from './messages'

const hidden = 'db_unavailable stack at client.ts:1'

it('maps problem responses to plain sentences and drops codes', () => {
  expect(
    messageForError(
      new ApiError(500, { status: 500, code: 'internal_error', detail: hidden }, 'req-9'),
    ),
  ).toBe('Something went wrong on the server. Request id req-9.')

  expect(
    messageForError(new ApiError(500, { status: 500, code: 'internal_error', detail: hidden })),
  ).toBe('Something went wrong on the server.')

  expect(messageForError(new ApiError(401, { code: 'unauthenticated', detail: hidden }))).toBeNull()
  expect(messageForError(new ApiError(403, { code: 'forbidden', detail: hidden }))).toBe(
    'Your role does not allow this. Ask an Owner.',
  )
  expect(messageForError(new ApiError(404, { code: 'not_found', detail: hidden }))).toBe(
    'That page does not exist.',
  )
  expect(messageForError(new ApiError(422, { code: 'validation_failed', detail: hidden }))).toBe(
    'Some of the information needs to be corrected.',
  )
  expect(messageForError(new ApiError(409, { code: 'node_name_taken', detail: hidden }))).toBe(
    'That conflicts with something already saved.',
  )
  expect(messageForError(new Error(hidden))).toBeNull()

  const server = messageForError(new ApiError(503, { code: hidden, detail: hidden, title: hidden }))
  expect(server).toBe('Something went wrong on the server.')
  expect(server).not.toContain(hidden)
})
