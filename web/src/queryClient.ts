import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { handleApiError } from '@/ui/errors/handle'

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => handleApiError(error),
  }),
  mutationCache: new MutationCache({
    onError: (error) => handleApiError(error, 'mutation'),
  }),
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})
