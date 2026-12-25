<script lang="ts">
  import { onDestroy } from 'svelte'
  import { amountCents, MAX_HOURS, MAX_RATE, parseHundredths, type Entry, type Job } from '../shared/money.ts'
  import * as api from './api.ts'
  import { formatInput, formatMoney } from './format.ts'

  type Props = {
    job: Job
    month: string
    onentry: (id: number, month: string, entry: Entry) => void
    onlost: (job: Job, month: string, message: string) => void
    onedit: () => void
  }
  let props: Props = $props()
  const job = $derived(props.job)
  // The card is recreated per month, so saves stay tied to the month they were typed in.
  // svelte-ignore state_referenced_locally
  const month = props.month

  // Null means "not edited": the field then shows the saved value.
  let hoursDraft = $state<string | null>(null)
  let rateDraft = $state<string | null>(null)
  let error = $state('')
  let saving = $state(false)
  let destroyed = false
  onDestroy(() => (destroyed = true))

  const savedRate = $derived(job.entry?.rateCents ?? job.rateCents)
  const hoursText = $derived(hoursDraft ?? (job.entry ? formatInput(job.entry.hours) : ''))
  const rateText = $derived(rateDraft ?? formatInput(savedRate))
  const hours = $derived(parseHundredths(hoursText))
  const rate = $derived(parseHundredths(rateText))
  const dirty = $derived(hours !== (job.entry?.hours ?? null) || rate !== savedRate)
  const checked = $derived(!!job.entry?.checked && !dirty)
  const locked = $derived(job.archived && !job.entry)
  const id = $props.id()

  async function save() {
    if (saving) return
    if (!hoursText.trim() && !job.entry) return
    if (hours === null || hours > MAX_HOURS) {
      error = `Enter hours from 0 to ${MAX_HOURS / 100}, such as 42.5.`
      return
    }
    if (rate === null || rate > MAX_RATE) {
      error = `Enter a rate from 0 to ${MAX_RATE / 100}, such as 30.50.`
      return
    }
    error = ''
    if (!dirty) {
      hoursDraft = rateDraft = null
      return
    }
    const typed = [hoursText, rateText]
    const target = job
    saving = true
    try {
      const entry = await api.saveMonth(target.id, month, hours, rate)
      props.onentry(target.id, month, entry)
    } catch (cause) {
      const message = (cause as Error).message
      if (destroyed) props.onlost(target, month, message)
      else error = message
      return
    } finally {
      saving = false
    }
    if (hoursText === typed[0] && rateText === typed[1]) hoursDraft = rateDraft = null
    else await save() // edited while the request was running
  }

  async function toggleCheck(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget
    error = ''
    saving = true
    try {
      props.onentry(job.id, month, await api.setChecked(job.id, month, input.checked))
    } catch (cause) {
      error = (cause as Error).message
      input.checked = checked
    } finally {
      saving = false
    }
  }

  function submit(event: SubmitEvent) {
    event.preventDefault()
    void save()
  }
</script>

<article class={["slip", { checked, locked }]} aria-labelledby="{id}-name">
  <div class="body">
    <div class="who">
      <h2 id="{id}-name">{job.name}</h2>
      <span class="code">{job.code}</span>
      {#if job.archived}<span class="tag">Archived</span>{/if}
      <button class="quiet edit" onclick={props.onedit} aria-label="Edit {job.name}">Edit</button>
    </div>
    {#if job.description}<p class="description">{job.description}</p>{/if}

    {#if locked}
      <p class="hint">Restore this job from Edit to add hours.</p>
    {:else}
      <form class="sum" onsubmit={submit}>
        <label>
          <span>Hours</span>
          <input
            inputmode="decimal"
            autocomplete="off"
            placeholder="0"
            value={hoursText}
            oninput={(event) => (hoursDraft = event.currentTarget.value)}
            onblur={save}
            aria-describedby={error ? `${id}-error` : undefined}
          />
        </label>
        <span class="sign" aria-hidden="true">×</span>
        <label>
          <span>€ per hour</span>
          <input
            inputmode="decimal"
            autocomplete="off"
            value={rateText}
            oninput={(event) => (rateDraft = event.currentTarget.value)}
            onblur={save}
            aria-describedby={error ? `${id}-error` : undefined}
          />
        </label>
        <span class="sign" aria-hidden="true">=</span>
        <output aria-label="Expected amount">
          {hours !== null && rate !== null ? formatMoney(amountCents(hours, rate)) : '–'}
        </output>
        <button type="submit" hidden>Save</button>
      </form>
    {/if}
    {#if error}<p class="error" id="{id}-error" role="alert">{error}</p>{/if}
  </div>

  <label class="stub">
    <input type="checkbox" {checked} disabled={!job.entry || dirty || saving} onchange={toggleCheck} />
    <span class="stub-title">Received in bank</span>
    <span class="hint">
      {#if locked}No hours this month
      {:else if saving}Saving
      {:else if dirty}Not saved yet
      {:else if !job.entry}Enter hours first
      {:else if checked}Amount matches
      {:else}Tick when it matches{/if}
    </span>
  </label>
</article>
