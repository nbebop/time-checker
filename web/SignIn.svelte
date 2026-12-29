<script lang="ts">
  import type { SignInForm } from '../shared/sign-in.ts'
  import * as api from './api.ts'
  import { getBotToken } from './turnstile.ts'

  type Props = { message: string; onsignedin: (account: api.Account) => void }
  let { message, onsignedin }: Props = $props()

  let email = $state('')
  let code = $state('')
  let codeSent = $state(false)
  let status = $state('')
  let error = $state('')
  let busy = $state(false)
  let form = $state<SignInForm | null>(null)
  let botCheck: HTMLElement

  // When this fails, asking for a code tries again and shows the reason.
  api.getSignInForm().then((loaded) => (form ??= loaded), () => {})

  function focus(element: HTMLInputElement) {
    element.focus()
  }

  async function run(action: () => Promise<void>) {
    error = ''
    status = ''
    busy = true
    try {
      await action()
    } catch (cause) {
      error = (cause as Error).message
    } finally {
      busy = false
    }
  }

  async function sendCode() {
    form ??= await api.getSignInForm()
    const token = form.siteKey && (await getBotToken(botCheck, form.siteKey))
    form.full = (await api.requestCode(email, token)).full
  }

  function requestCode(event: SubmitEvent) {
    event.preventDefault()
    void run(async () => {
      await sendCode()
      codeSent = true
    })
  }

  function resend() {
    void run(async () => {
      await sendCode()
      code = ''
      status = 'If a new code arrives, use that one. The earlier code no longer works.'
    })
  }

  function signIn(event: SubmitEvent) {
    event.preventDefault()
    void run(async () => onsignedin(await api.signIn(email, code)))
  }

  function changeEmail() {
    codeSent = false
    code = ''
    status = ''
    error = ''
  }
</script>

<main class="sign-in">
  <h1>TickMyPay</h1>
  {#if codeSent}
    <form onsubmit={signIn}>
      <p>
        {#if form?.full}
          Sign-ups are full. If {email.trim()} already has an account, a six-digit code is on its way.
        {:else}
          A six-digit code is on its way to {email.trim()}.
        {/if}
        It works for 10 minutes. Check your spam folder too.
      </p>
      <label>
        <span>Code from the email</span>
        <input
          class="code-input"
          {@attach focus}
          bind:value={code}
          required
          inputmode="numeric"
          autocomplete="one-time-code"
          pattern="\s*(\d\s*){'{'}6{'}'}"
          title="Six digits"
        />
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <p class="hint" role="status">{status}</p>
      <div class="actions"><button class="primary" disabled={busy}>Sign in</button></div>
      <div class="actions">
        <button type="button" class="quiet" disabled={busy} onclick={resend}>Send a new code</button>
        <button type="button" class="quiet" disabled={busy} onclick={changeEmail}>Use another email</button>
      </div>
    </form>
  {:else}
    {#if message}<p class="notice" role="status">{message}</p>{/if}
    <form onsubmit={requestCode}>
      {#if form?.full}
        <p>Sign-ups are full at the moment. If you already have an account, enter your email address to get a sign-in code.</p>
      {:else}
        <p>Enter your email address to get a sign-in code. You don't need a password. If you are new, this creates your account.</p>
      {/if}
      <label>
        <span>Email</span>
        <input {@attach focus} bind:value={email} type="email" required maxlength="254" autocomplete="email" />
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions"><button class="primary" disabled={busy}>Send code</button></div>
    </form>
  {/if}
  <!-- Empty, unless the bot check needs the visitor to do something. -->
  <div bind:this={botCheck}></div>
  <p class="hint"><a href="https://tickmypay.com/privacy">Privacy</a></p>
</main>
