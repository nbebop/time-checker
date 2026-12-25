import type { Entry, Job, JobInput, MonthInput, SavedMonth } from '../shared/money.ts'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error('Time Checker is not running. Start it, then try again.')
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({ error: null }))
    throw new Error(error ?? `The server answered with error ${response.status}.`)
  }
  return response.status === 204 ? (undefined as T) : response.json()
}

export const listJobs = (month: string) => request<Job[]>('GET', `/months/${month}`)
export const createJob = (job: JobInput) => request<{ id: number }>('POST', '/jobs', job)
export const updateJob = (id: number, job: JobInput) => request<void>('PUT', `/jobs/${id}`, job)
export const deleteJob = (id: number) => request<void>('DELETE', `/jobs/${id}`)
export const setArchived = (id: number, archived: boolean) =>
  request<void>('PUT', `/jobs/${id}/archived`, { archived })
export const saveMonth = (id: number, month: string, input: MonthInput) =>
  request<Entry>('PUT', `/jobs/${id}/months/${month}`, input)
export const listPreviousMonths = (id: number, month: string) =>
  request<SavedMonth[]>('GET', `/jobs/${id}/months/${month}/previous`)
export const applyDeductions = (id: number, month: string, months: string[]) =>
  request<void>('PUT', `/jobs/${id}/months/${month}/previous/deductions`, { months })
export const setChecked = (id: number, month: string, checked: boolean) =>
  request<Entry>('PUT', `/jobs/${id}/months/${month}/check`, { checked })
