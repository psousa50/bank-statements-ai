import { expect, test, describe, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, waitFor, cleanup, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TransactionsPage } from '@/pages/Transactions'
import { ApiProvider } from '@/api/ApiContext'
import { createMockApiClient } from '../createMockApiClient'
import { Transaction, TransactionListResponse } from '@/types/Transaction'
import { TransactionClient } from '@/api/TransactionClient'

const createTransaction = (overrides: Partial<Transaction> = {}): Transaction => ({
  id: '1',
  date: '2024-01-15',
  description: 'Test Transaction',
  normalized_description: 'test transaction',
  amount: -50.0,
  created_at: '2024-01-15T10:00:00Z',
  categorization_status: 'UNCATEGORIZED',
  exclude_from_analytics: false,
  is_split_parent: false,
  is_split_child: false,
  ...overrides,
})

const createPaginatedResponse = (transactions: Transaction[]): TransactionListResponse => ({
  transactions,
  total: transactions.length,
  page: 1,
  page_size: 20,
  total_pages: 1,
  total_amount: transactions.reduce((sum, t) => sum + t.amount, 0),
})

const categories = [
  { id: 'cat-groceries', name: 'Groceries' },
  { id: 'cat-transport', name: 'Transport' },
]

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

type MockTransactionApi = Partial<{ [K in keyof TransactionClient]: TransactionClient[K] }>

const renderPage = (transactions: Transaction[], transactionApi: MockTransactionApi = {}) => {
  const apiClient = createMockApiClient({
    transactions: {
      getAll: vi.fn().mockResolvedValue(createPaginatedResponse(transactions)),
      ...transactionApi,
    },
    categories: {
      getAll: vi.fn().mockResolvedValue({ categories, total: categories.length }),
      getRootCategories: vi.fn().mockResolvedValue({ categories, total: categories.length }),
    },
    accounts: {
      getAll: vi.fn().mockResolvedValue([{ id: 'acc-1', name: 'Current Account' }]),
    },
  })

  const user = userEvent.setup()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/transactions']}>
        <ApiProvider client={apiClient}>
          <TransactionsPage />
        </ApiProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

  return { apiClient, user }
}

const twoUncategorized = () => [
  createTransaction({ id: 'tx-1', description: 'Tesco Stores', normalized_description: 'tesco stores' }),
  createTransaction({ id: 'tx-2', description: 'Shell Garage', normalized_description: 'shell garage' }),
]

const categorized = (id: string, description: string, categoryId: string): Transaction =>
  createTransaction({
    id,
    description,
    category_id: categoryId,
    categorization_status: 'CATEGORIZED',
  })

const rowFor = (description: string) => screen.getByText(description).closest('tr')!

const pickCategory = async (user: ReturnType<typeof userEvent.setup>, description: string, categoryName: string) => {
  const row = rowFor(description)
  await user.type(within(row).getByRole('textbox'), categoryName)
  await user.click(await within(row).findByRole('button', { name: categoryName }))
}

const categoryShownFor = (description: string, categoryName: string) =>
  within(rowFor(description)).queryByText(categoryName)

describe('categorizing a transaction stays responsive', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  test('does not refetch the transaction list', async () => {
    const getAll = vi.fn().mockResolvedValue(createPaginatedResponse(twoUncategorized()))
    const categorize = vi.fn((id: string, categoryId?: string) =>
      Promise.resolve(categorized(id, 'Tesco Stores', categoryId!))
    )
    const { user } = renderPage(twoUncategorized(), { getAll, categorize })

    await screen.findByText('Tesco Stores')
    const fetchesBefore = getAll.mock.calls.length

    await pickCategory(user, 'Tesco Stores', 'Groceries')

    await waitFor(() => expect(categorize).toHaveBeenCalledWith('tx-1', 'cat-groceries'))
    expect(getAll).toHaveBeenCalledTimes(fetchesBefore)
  })

  test('shows the chosen category before the save completes', async () => {
    const save = deferred<Transaction>()
    const { user } = renderPage(twoUncategorized(), { categorize: vi.fn(() => save.promise) })

    await screen.findByText('Tesco Stores')
    await pickCategory(user, 'Tesco Stores', 'Groceries')

    expect(categoryShownFor('Tesco Stores', 'Groceries')).toBeInTheDocument()

    await act(async () => {
      save.resolve(categorized('tx-1', 'Tesco Stores', 'cat-groceries'))
    })
  })

  test('keeps the row in place once the save completes', async () => {
    const categorize = vi.fn((id: string, categoryId?: string) =>
      Promise.resolve(categorized(id, 'Tesco Stores', categoryId!))
    )
    const { user } = renderPage(twoUncategorized(), { categorize })

    await screen.findByText('Tesco Stores')
    await pickCategory(user, 'Tesco Stores', 'Groceries')

    await waitFor(() => expect(categorize).toHaveBeenCalled())
    expect(categoryShownFor('Tesco Stores', 'Groceries')).toBeInTheDocument()
    expect(screen.getByText('Shell Garage')).toBeInTheDocument()
  })

  test('puts the category back when the save fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { user } = renderPage(twoUncategorized(), {
      categorize: vi.fn(() => Promise.reject(new Error('Network error'))),
    })

    await screen.findByText('Tesco Stores')
    await pickCategory(user, 'Tesco Stores', 'Groceries')

    await waitFor(() => {
      expect(categoryShownFor('Tesco Stores', 'Groceries')).not.toBeInTheDocument()
    })

    consoleSpy.mockRestore()
  })

  test('ignores a second pick on the same row while the first is still saving', async () => {
    const save = deferred<Transaction>()
    const categorize = vi.fn(() => save.promise)
    const { user } = renderPage(twoUncategorized(), { categorize })

    await screen.findByText('Tesco Stores')
    await pickCategory(user, 'Tesco Stores', 'Groceries')
    await pickCategory(user, 'Tesco Stores', 'Transport')

    expect(categorize).toHaveBeenCalledTimes(1)
    expect(categorize).toHaveBeenCalledWith('tx-1', 'cat-groceries')

    await act(async () => {
      save.resolve(categorized('tx-1', 'Tesco Stores', 'cat-groceries'))
    })
  })

  test('asks for the similar and previous-category counts in parallel', async () => {
    const countSimilar = deferred<{ count: number }>()
    const countByCategory = deferred<{ count: number }>()
    const countSimilarSpy = vi.fn(() => countSimilar.promise)
    const countByCategorySpy = vi.fn(() => countByCategory.promise)

    const { user } = renderPage([categorized('tx-1', 'Tesco Stores', 'cat-transport')], {
      categorize: vi.fn((id: string, categoryId?: string) =>
        Promise.resolve(categorized(id, 'Tesco Stores', categoryId!))
      ),
      countSimilar: countSimilarSpy,
      countByCategory: countByCategorySpy,
    })

    await screen.findByText('Tesco Stores')
    await pickCategory(user, 'Tesco Stores', 'Groceries')

    await waitFor(() => expect(countSimilarSpy).toHaveBeenCalled())
    expect(countByCategorySpy).toHaveBeenCalled()

    await act(async () => {
      countSimilar.resolve({ count: 1 })
      countByCategory.resolve({ count: 0 })
    })
  })
})
