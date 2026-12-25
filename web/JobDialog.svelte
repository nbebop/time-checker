<script lang="ts">
  import { MAX_HOURS, MAX_RATE, parseHundredths, type Job } from '../shared/money.ts'
  import * as api from './api.ts'
  import { formatInput } from './format.ts'

  type Props = { job: Job | null; onclose: () => void; onchanged: () => void }
  let props: Props = $props()
  // The dialog is created for one job, and its fields start from that job's values.
  // svelte-ignore state_referenced_locally
  const job = props.job

  let name = $state(job?.name ?? '')
  let code = $state(job?.code ?? '')
  let rate = $state(job ? formatInput(job.rateCents) : '')
  let sessionLength = $state(job?.sessionLength ? formatInput(job.sessionLength) : '')
  let description = $state(job?.description ?? '')
  let error = $state('')
  let busy = $state(false)

  function open(element: HTMLDialogElement) {
    element.showModal()
  }

  async function run(action: () => Promise<unknown>) {
    error = ''
    busy = true
    try {
      await action()
      props.onchanged()
      props.onclose()
    } catch (cause) {
      error = (cause as Error).message
    } finally {
      busy = false
    }
  }

  function submit(event: SubmitEvent) {
    event.preventDefault()
    const rateCents = parseHundredths(rate)
    if (rateCents === null || rateCents > MAX_RATE) {
      error = `Enter a rate from 0 to ${MAX_RATE / 100}, such as 30.50.`
      return
    }
    const length = sessionLength.trim() ? parseHundredths(sessionLength) : null
    if (sessionLength.trim() && (!length || length > MAX_HOURS)) {
      error = `Enter hours per session above 0 and up to ${MAX_HOURS / 100}, such as 1.5.`
      return
    }
    const input = { name, code: code.trim(), description, rateCents, sessionLength: length }
    void run(() => (job ? api.updateJob(job.id, input) : api.createJob(input)))
  }

  function remove() {
    if (job && confirm(`Delete ${job.name}? This cannot be undone.`)) void run(() => api.deleteJob(job.id))
  }
</script>

<dialog {@attach open} onclose={props.onclose} aria-labelledby="dialog-title">
  <form onsubmit={submit}>
    <h2 id="dialog-title">{job ? 'Edit job' : 'Add job'}</h2>
    <label>
      <span>Name</span>
      <input bind:value={name} required maxlength="100" autocomplete="off" />
    </label>
    <div class="pair">
      <label>
        <span>ID</span>
        <input
          bind:value={code}
          required
          maxlength="20"
          pattern="\s*[A-Za-z0-9_\-]+\s*"
          title="Letters, digits, hyphens and underscores"
          placeholder="ACME"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <label>
        <span>€ per hour</span>
        <input bind:value={rate} required inputmode="decimal" autocomplete="off" />
      </label>
    </div>
    <label>
      <span>Hours per session (optional)</span>
      <input bind:value={sessionLength} inputmode="decimal" autocomplete="off" />
    </label>
    {#if job}<p class="hint">Saved months keep their own rate and session length.</p>{/if}
    <label>
      <span>Description (optional)</span>
      <textarea bind:value={description} rows="3" maxlength="1000"></textarea>
    </label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button class="primary" disabled={busy}>{job ? 'Save changes' : 'Add job'}</button>
      <button type="button" class="quiet" onclick={props.onclose}>Cancel</button>
      {#if job}
        <span class="spacer"></span>
        {#if job.archived}
          <button type="button" class="quiet" disabled={busy} onclick={() => run(() => api.setArchived(job.id, false))}>Restore job</button>
        {:else if job.hasHistory}
          <button type="button" class="quiet" disabled={busy} onclick={() => run(() => api.setArchived(job.id, true))}>Archive job</button>
        {/if}
        {#if !job.hasHistory}
          <button type="button" class="quiet danger" disabled={busy} onclick={remove}>Delete job</button>
        {/if}
      {/if}
    </div>
  </form>
</dialog>
