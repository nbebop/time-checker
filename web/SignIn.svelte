<script lang="ts">
  import * as api from './api.ts'

  type Props = { message: string; onsignedin: (account: api.Account) => void }
  let { message, onsignedin }: Props = $props()

  let email = $state('')
  let code = $state('')
  let codeSent = $state(false)
  let status = $state('')
  let error = $state('')
  let busy = $state(false)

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

  function requestCode(event: SubmitEvent) {
    event.preventDefault()
    void run(async () => {
      await api.requestCode(email)
      codeSent = true
    })
  }

  function resend() {
    void run(async () => {
      await api.requestCode(email)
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
      <p>If {email.trim()} is invited, a six-digit code is on its way. It works for 10 minutes. Check your spam folder too.</p>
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
      <p>Enter your email address to get a sign-in code. You don't need a password.</p>
      <label>
        <span>Email</span>
        <input {@attach focus} bind:value={email} type="email" required maxlength="254" autocomplete="email" />
      </label>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions"><button class="primary" disabled={busy}>Send code</button></div>
    </form>
  {/if}
</main>
