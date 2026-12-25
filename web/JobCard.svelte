<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import {
    deductionCents,
    MAX_DEDUCTIONS,
    MAX_HOURS,
    MAX_RATE,
    MAX_SESSIONS,
    MAX_VAT,
    parseHundredths,
    payoutCents,
    sessionHours,
    type Deduction,
    type Entry,
    type Job,
  } from '../shared/money.ts'
  import * as api from './api.ts'
  import { formatInput, formatMoney } from './format.ts'
  import PreviousMonthsDialog from './PreviousMonthsDialog.svelte'

  type Props = {
    job: Job
    month: string
    onentry: (id: number, month: string, entry: Entry) => void
    onlost: (job: Job, month: string, message: string) => void
    onedit: () => void
  }
  /** A deduction as typed. */
  type Row = { name: string; price: string; hourly: boolean; vat: string }
  let props: Props = $props()
  const job = $derived(props.job)
  // The card is recreated per month, so saves stay tied to the month they were typed in.
  // svelte-ignore state_referenced_locally
  const month = props.month

  // Null means "not edited": the field then shows the saved value.
  let sessionsDraft = $state<string | null>(null)
  let hoursDraft = $state<string | null>(null)
  let rateDraft = $state<string | null>(null)
  let rowsDraft = $state<Row[] | null>(null)
  let showDeductions = $state(false)
  let panel = $state<HTMLElement>()
  let toggle = $state<HTMLElement>()
  let error = $state('')
  let saving = $state(false)
  let pendingSave: Promise<void> | null = null
  let choosingMonths = $state(false)
  let appliedTo = $state(0)
  let destroyed = false
  onDestroy(() => (destroyed = true))

  const savedRate = $derived(job.entry?.rateCents ?? job.rateCents)
  const savedSessions = $derived(job.entry?.sessions ?? null)
  const sessionLength = $derived(job.entry?.sessionLength ?? job.sessionLength)
  const sessionsText = $derived(sessionsDraft ?? (savedSessions === null ? '' : formatInput(savedSessions)))
  const bySession = $derived(sessionLength !== null && sessionsText.trim() !== '')
  const sessions = $derived(bySession ? parseHundredths(sessionsText) : null)
  // Filled-in sessions decide the hours. Without them the hours are typed.
  const hoursText = $derived.by(() => {
    if (bySession) return sessions === null ? '' : formatInput(sessionHours(sessions, sessionLength!))
    return hoursDraft ?? (job.entry ? formatInput(job.entry.hours) : '')
  })
  const rateText = $derived(rateDraft ?? formatInput(savedRate))
  const hours = $derived(parseHundredths(hoursText))
  const rate = $derived(parseHundredths(rateText))
  const savedDeductions = $derived(job.entry?.deductions ?? [])
  const rows = $derived(rowsDraft ?? (savedDeductions.length ? savedDeductions.map(toRow) : [blankRow()]))
  const parsedRows = $derived(rows.map(parseRow))
  const rowCosts = $derived(
    parsedRows.map((row) => (row && (hours !== null || !row.hourly) ? deductionCents(row, hours ?? 0) : null)),
  )
  const deductions = $derived(parsedRows.filter((_, index) => !isBlank(rows[index])))
  const payout = $derived(
    hours !== null && rate !== null && allValid(deductions) ? payoutCents({ hours, rateCents: rate, deductions }) : null,
  )
  const deducted = $derived(
    hours !== null && allValid(deductions)
      ? deductions.reduce((sum, deduction) => sum + deductionCents(deduction, hours), 0)
      : null,
  )
  const dirty = $derived(
    sessions !== savedSessions ||
      hours !== (job.entry?.hours ?? null) ||
      rate !== savedRate ||
      JSON.stringify(deductions) !== JSON.stringify(savedDeductions),
  )
  const checked = $derived(!!job.entry?.checked && !dirty)
  const locked = $derived(job.archived && !job.entry)
  const id = $props.id()

  function blankRow(): Row {
    return { name: '', price: '', hourly: false, vat: '' }
  }

  function isBlank(row: Row): boolean {
    return !row.name.trim() && !row.price.trim() && !row.vat.trim()
  }

  function allValid(list: (Deduction | null)[]): list is Deduction[] {
    return !list.includes(null)
  }

  function toRow({ name, priceCents, hourly, vat }: Deduction): Row {
    return { name, price: formatInput(priceCents), hourly, vat: vat ? formatInput(vat) : '' }
  }

  function parseRow(row: Row): Deduction | null {
    const name = row.name.trim()
    const priceCents = parseHundredths(row.price)
    const vat = row.vat.trim() ? parseHundredths(row.vat) : 0
    if (!name || priceCents === null || priceCents > MAX_RATE || vat === null || vat > MAX_VAT) return null
    return { name, priceCents, hourly: row.hourly, vat }
  }

  function editRow(index: number, change: Partial<Row>) {
    rowsDraft = rows.map((row, at) => (at === index ? { ...row, ...change } : row))
  }

  async function focusLastRow() {
    await tick()
    panel?.querySelector<HTMLElement>('.deduction:last-of-type input')?.focus()
  }

  function toggleDeductions() {
    showDeductions = !showDeductions
    if (showDeductions && isBlank(rows[rows.length - 1])) void focusLastRow()
  }

  function addRow() {
    rowsDraft = [...rows, blankRow()]
    void focusLastRow()
  }

  function removeRow(index: number) {
    const rest = rows.filter((_, at) => at !== index)
    rowsDraft = rest.length ? rest : [blankRow()]
    if (rest.length) void focusLastRow()
    else {
      showDeductions = false
      toggle?.focus()
    }
    void save()
  }

  function leaveRow(event: FocusEvent & { currentTarget: HTMLElement }) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) void save()
  }

  function clearDrafts() {
    sessionsDraft = hoursDraft = rateDraft = null
    // An empty row stays, so that it does not vanish under the pointer.
    if (!rows.some(isBlank)) rowsDraft = null
  }

  /** Resolves once everything typed is saved, or an error is shown. */
  function save(): Promise<void> {
    pendingSave ??= persist().finally(() => (pendingSave = null))
    return pendingSave
  }

  // Previous months get the saved deductions, so what was just typed is saved first.
  async function chooseMonths() {
    appliedTo = 0
    await save()
    if (!dirty && !error && savedDeductions.length) choosingMonths = true
  }

  async function persist() {
    if (saving) return
    if (bySession && (sessions === null || sessions > MAX_SESSIONS)) {
      error = `Enter sessions from 0 to ${MAX_SESSIONS / 100}, such as 12.`
      return
    }
    if (!allValid(deductions)) {
      error = `Give each deduction a name, an amount from 0 to ${MAX_RATE / 100} and VAT from 0 to ${MAX_VAT / 100}%.`
      return
    }
    if (!hoursText.trim() && !job.entry) {
      error = deductions.length ? 'Enter the hours of this month to save the deductions. 0 is allowed.' : ''
      return
    }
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
      clearDrafts()
      return
    }
    const typedNow = () => [sessionsText, hoursText, rateText, JSON.stringify(rows)].join('\n')
    const typed = typedNow()
    const target = job
    saving = true
    try {
      const entry = await api.saveMonth(
        target.id,
        month,
        sessions !== null && sessionLength !== null
          ? { sessions, sessionLength, rateCents: rate, deductions }
          : { hours, rateCents: rate, deductions },
      )
      props.onentry(target.id, month, entry)
    } catch (cause) {
      const message = (cause as Error).message
      if (destroyed) props.onlost(target, month, message)
      else error = message
      return
    } finally {
      saving = false
    }
    if (typedNow() === typed) clearDrafts()
    else await persist() // edited while the request was running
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
        {#if sessionLength !== null}
          <label>
            <span>Sessions ({formatInput(sessionLength)} h)</span>
            <input
              inputmode="decimal"
              autocomplete="off"
              placeholder="0"
              value={sessionsText}
              oninput={(event) => (sessionsDraft = event.currentTarget.value)}
              onblur={save}
              aria-describedby={error ? `${id}-error` : undefined}
            />
          </label>
        {/if}
        <label>
          <span>Hours</span>
          <input
            inputmode="decimal"
            autocomplete="off"
            placeholder="0"
            value={hoursText}
            readonly={bySession}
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
          {payout !== null ? formatMoney(payout) : '–'}
        </output>
        <button
          type="button"
          class="quiet deductions-toggle"
          bind:this={toggle}
          aria-expanded={showDeductions}
          aria-controls="{id}-deductions"
          onclick={toggleDeductions}
        >
          {#if !deductions.length}Deductions?
          {:else}Deductions {deducted !== null ? formatMoney(-deducted) : ''}{/if}
        </button>
        <div class="deductions" id="{id}-deductions" bind:this={panel} hidden={!showDeductions}>
          {#each rows as row, index}
            <div class="deduction" role="group" aria-label="Deduction {index + 1}" onfocusout={leaveRow}>
              <label class="name">
                <span>Deduction</span>
                <input
                  autocomplete="off"
                  maxlength="100"
                  placeholder="Rent"
                  value={row.name}
                  oninput={(event) => editRow(index, { name: event.currentTarget.value })}
                  aria-describedby={error ? `${id}-error` : undefined}
                />
              </label>
              <label>
                <span>€ excl. VAT</span>
                <input
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0"
                  value={row.price}
                  oninput={(event) => editRow(index, { price: event.currentTarget.value })}
                  aria-describedby={error ? `${id}-error` : undefined}
                />
              </label>
              <label>
                <span>Type</span>
                <select
                  value={row.hourly ? 'hourly' : 'fixed'}
                  onchange={(event) => editRow(index, { hourly: event.currentTarget.value === 'hourly' })}
                >
                  <option value="fixed">Fixed</option>
                  <option value="hourly">Per hour</option>
                </select>
              </label>
              <label class="vat">
                <span>VAT %</span>
                <input
                  inputmode="decimal"
                  autocomplete="off"
                  placeholder="0"
                  value={row.vat}
                  oninput={(event) => editRow(index, { vat: event.currentTarget.value })}
                  aria-describedby={error ? `${id}-error` : undefined}
                />
              </label>
              <output aria-label="Deduction including VAT">
                {rowCosts[index] !== null ? formatMoney(-rowCosts[index]) : '–'}
              </output>
              <button
                type="button"
                class="quiet"
                aria-label="Remove {row.name.trim() || `deduction ${index + 1}`}"
                onclick={() => removeRow(index)}>Remove</button
              >
            </div>
          {/each}
          {#if rows.length < MAX_DEDUCTIONS}
            <button type="button" class="quiet" onclick={addRow}>Add deduction</button>
          {/if}
          {#if deductions.length}
            <button type="button" class="quiet" onclick={chooseMonths}>Apply to previous months…</button>
          {/if}
          <p class="hint" role="status">
            {#if appliedTo}Applied to {appliedTo} previous {appliedTo === 1 ? 'month' : 'months'}.{/if}
          </p>
        </div>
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

{#if choosingMonths}
  <PreviousMonthsDialog
    {job}
    {month}
    deductions={savedDeductions}
    onclose={() => (choosingMonths = false)}
    onapplied={(count) => (appliedTo = count)}
  />
{/if}
