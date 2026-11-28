import { load } from 'js-yaml'
import createClient from 'openapi-fetch'
import { expect, it } from 'vitest'
import { generatedHandlers } from '@/mocks/generated/handlers'
import { server } from '@/mocks/server'
import specText from '../../../api/openapi.yaml?raw'
import type { paths } from './generated/schema'

type Spec = { components: { schemas: { Version: { examples: unknown[] } } } }

it('answers the generated client with the example of the contract', async () => {
  const spec = load(specText) as Spec
  server.use(...generatedHandlers)
  const client = createClient<paths>({ baseUrl: `${window.location.origin}/api/v1` })

  const { data, error } = await client.GET('/version')

  expect(error).toBeUndefined()
  expect(data).toEqual(spec.components.schemas.Version.examples[0])
})
