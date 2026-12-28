<script lang="ts">
  import * as api from './api.ts'
  import App from './App.svelte'
  import SignIn from './SignIn.svelte'

  /** Undefined until the server has answered. */
  let account = $state<api.Account | null | undefined>()
  let message = $state('')
  let error = $state('')

  function signedOut(reason: string) {
    // Several requests can fail together. An explanation must not be replaced by an empty one.
    message = account === null ? message || reason : reason
    account = null
  }

  async function load() {
    error = ''
    try {
      account = await api.getAccount()
    } catch (cause) {
      if (account === undefined) error = (cause as Error).message
    }
  }

  api.whenSignedOut(signedOut)
  void load()
</script>

{#if account}
  <App email={account.email} onsignedout={signedOut} />
{:else if account === null}
  <SignIn {message} onsignedin={(signedIn) => (account = signedIn)} />
{:else if error}
  <p class="notice" role="alert">
    {error}
    <button class="quiet" onclick={load}>Reload</button>
  </p>
{/if}
