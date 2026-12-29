import type { ExportedJob } from '../shared/export.ts'
import type { Entry, Job, JobInput, MonthInput, SavedMonth } from '../shared/money.ts'
import type { SignInForm } from '../shared/sign-in.ts'

export type Account = { email: string }

/** Set by the page that shows the sign-in form. Called when the session has ended. */
let onSignedOut = (_message: string) => {}
export function whenSignedOut(callback: (message: string) => void): void {
  onSignedOut = callback
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach TickMyPay. Check your internet connection, then try again.')
  }
  if (response.status === 401) {
    onSignedOut(method === 'GET' ? '' : 'You were signed out, so your last change was not saved.')
    throw new Error('Sign in to continue.')
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({ error: null }))
    throw new Error(error ?? `The server answered with error ${response.status}.`)
  }
  return response.status === 204 ? (undefined as T) : response.json()
}

export const getSignInForm = () => request<SignInForm>('GET', '/auth/form')
export const requestCode = (email: string, botToken: string | null) =>
  request<{ full: boolean }>('POST', '/auth/code', { email, botToken })
export const signIn = (email: string, code: string) => request<Account>('POST', '/auth/session', { email, code })
export const signOut = () => request<void>('DELETE', '/auth/session')
export const getAccount = () => request<Account>('GET', '/account')
export const deleteAccount = () => request<void>('DELETE', '/account')
export const exportJobs = () => request<ExportedJob[]>('GET', '/export')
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
