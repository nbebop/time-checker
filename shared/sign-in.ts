/** Names the form in the bot check, so a token made for something else is rejected. */
export const BOT_CHECK_ACTION = 'sign-in'

export type SignInForm = {
  /** Null when there is no bot check, which is only possible in local development. */
  siteKey: string | null
  /** No new accounts at the moment. People with an account can still sign in. */
  full: boolean
}
