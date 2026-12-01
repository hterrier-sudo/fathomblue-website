/* CCB-058: forgot-password.html and reset-password.html.
   Supabase Auth REST API with plain fetch. Tokens, passwords and emails stay
   in memory: never in storage, cookies, the URL or the console. */
(() => {
  'use strict'

  const SUPABASE_URL = 'https://jndfzjbixgxytbufqsgd.supabase.co'
  // Public by design. Only ever sent as apikey, never as a Bearer token
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Ni9MwlXCEM5L2A8gZJQJcw_5tFUAkTT'
  const REQUEST_TIMEOUT_MS = 20000

  let activeRequest = null // the running request's AbortController

  /* Returns { status, code, data }. Status 0 means no readable response. */
  const authRequest = async (method, path, body, accessToken) => {
    const headers = { apikey: SUPABASE_PUBLISHABLE_KEY }
    if (body) headers['Content-Type'] = 'application/json'
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`

    const controller = new AbortController()
    activeRequest = controller
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    let status = 0
    let data = null

    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
        signal: controller.signal
      })
      status = res.status
      try {
        data = await res.json()
      } catch {
        data = null // 204 and some server errors have no JSON body
      }
    } catch {
      status = 0
    } finally {
      clearTimeout(timer)
    }

    const code = data && typeof data.error_code === 'string' ? data.error_code : ''
    return { status, code, data }
  }

  const isOk = (res) => res.status >= 200 && res.status < 300

  // No usable answer: the server may or may not have done what was asked
  const isLost = (res) => res.status === 0 || res.status === 408 || res.status >= 500

  const setMessage = (el, type, text, link) => {
    el.className = `reset__message reset__message--${type}`
    el.textContent = text
    if (!link) return
    const a = document.createElement('a')
    a.href = link.href
    a.textContent = link.text
    el.append(' ', a)
  }

  /* Ties the error text to the field, so moving focus there reads it out.
     A field's own hint (data-hint) stays tied to it, after the error. */
  const setInvalid = (field, message) => {
    const { hint } = field.dataset
    field.setAttribute('aria-invalid', 'true')
    field.setAttribute('aria-describedby', hint ? `${message.id} ${hint}` : message.id)
    field.focus()
  }

  const clearInvalid = (field) => {
    const { hint } = field.dataset
    field.removeAttribute('aria-invalid')
    if (hint) field.setAttribute('aria-describedby', hint)
    else field.removeAttribute('aria-describedby')
  }

  /* Looks and acts disabled but keeps keyboard focus, unlike the disabled attribute */
  const setBusy = (button, inputs, on) => {
    button.setAttribute('aria-disabled', String(on))
    for (const input of inputs) input.readOnly = on
  }

  /* ---------- forgot-password.html ---------- */
  const initForgot = (form) => {
    const fields = document.getElementById('forgotFields')
    const input = document.getElementById('forgotEmail')
    const button = document.getElementById('forgotBtn')
    const message = document.getElementById('forgotMessage')
    const label = button.textContent
    const COOLDOWN_MS = 60000
    let busy = false

    const unlock = () => {
      busy = false
      setBusy(button, [input], false)
      button.disabled = false
      button.textContent = label
    }

    const startCooldown = () => {
      // Disabling a focused button loses focus, and its countdown would be read out
      if (document.activeElement === button) message.focus()
      setBusy(button, [input], false)
      button.disabled = true
      const end = Date.now() + COOLDOWN_MS
      const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000)
        if (left <= 0) {
          unlock()
          return
        }
        button.textContent = `Try again in ${left}s`
        setTimeout(tick, 1000)
      }
      tick()
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (busy) return

      clearInvalid(input)
      const email = input.value.trim()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setMessage(message, 'error', 'Enter a valid email address.')
        setInvalid(input, message)
        return
      }

      busy = true
      setBusy(button, [input], true)
      button.textContent = 'Sending…'
      setMessage(message, 'info', 'Sending your request…')

      const res = await authRequest('POST', 'recover', { email })

      // Only a browser that reports being offline counts as "couldn't send".
      // A gateway error has no CORS headers, so it looks the same as a dropped
      // connection, and could happen only for addresses that have an account.
      if (res.status === 0 && navigator.onLine === false) {
        setMessage(message, 'error', "We couldn't send your request. Check your internet connection and try again.")
        unlock()
        return
      }

      setMessage(message, 'success', "If there's an account for that address, we've sent a reset link. Check your spam folder too.")
      startCooldown()
    })

    fields.disabled = false
  }

  /* ---------- reset-password.html ---------- */
  const initReset = (form) => {
    const fields = document.getElementById('resetFields')
    const password = document.getElementById('newPassword')
    const confirm = document.getElementById('confirmPassword')
    const button = document.getElementById('resetBtn')
    const message = document.getElementById('resetMessage')
    const formView = document.getElementById('resetFormView')
    const invalidView = document.getElementById('resetInvalidView')
    const doneView = document.getElementById('resetDoneView')
    const invalidText = document.getElementById('resetInvalidText')
    const signOutWarning = document.getElementById('signOutWarning')
    const label = button.textContent
    const invalidLinkText = invalidText.textContent
    const NEW_LINK = { href: 'forgot-password.html', text: 'Request a new reset link' }
    const MIN_CHARS = 10
    const MAX = 72 // Supabase counts bytes, so accented letters and emoji use more than one

    let tokenHash = ''
    let accessToken = ''
    const unconfirmed = new Set() // passwords sent without a usable answer
    let maybeChanged = false // like unconfirmed, but survives leaving the page
    let sending = false // a password change is on its way
    let finishing = false // the password has changed, signing out
    let visit = 0 // goes up when the page is left, so a running change stops
    let cleared = false // the form was cleared because the page was left
    let busy = false

    const clearSecrets = () => {
      tokenHash = ''
      accessToken = ''
      password.value = ''
      confirm.value = ''
    }

    const show = (view) => {
      for (const el of [formView, invalidView, doneView]) el.hidden = el !== view
      fields.disabled = view !== formView
    }

    /* Never says only that the link failed while a password change is unconfirmed */
    const showInvalid = () => {
      clearSecrets()
      invalidText.textContent = maybeChanged
        ? "We couldn't confirm that your password changed. Try signing in to the Fathom Blue app with the new password you chose, or request a new reset link."
        : invalidLinkText
      show(invalidView)
    }

    /* Moves the token from the address bar to memory. Never calls Supabase:
       email scanners open links and would use up the one-time token. */
    const readToken = () => {
      const token = new URLSearchParams(window.location.hash.slice(1)).get('token_hash') || ''
      history.replaceState(null, '', window.location.pathname)
      cleared = false
      clearSecrets()
      clearInvalid(password)
      clearInvalid(confirm)
      setMessage(message, 'info', '')
      if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) {
        showInvalid()
        return
      }
      tokenHash = token
      show(formView)
    }

    const localError = () => {
      const length = [...password.value].length
      if (length < MIN_CHARS) return [password, 'Use at least 10 characters.']
      if (length > MAX) return [password, 'Use no more than 72 characters.']
      if (new TextEncoder().encode(password.value).length > MAX) {
        return [password, 'That password is too long. Accented letters, emoji and some other characters use up more of the 72.']
      }
      if (password.value !== confirm.value) return [confirm, "The two passwords don't match."]
      return null
    }

    const fail = (text, link) => setMessage(message, 'error', text, link)

    const failField = (field, text) => {
      fail(text)
      setInvalid(field, message)
    }

    const finish = async () => {
      finishing = true
      maybeChanged = false
      const res = await authRequest('POST', 'logout?scope=global', null, accessToken)
      clearSecrets()
      unconfirmed.clear()
      signOutWarning.hidden = isOk(res)
      if (isOk(res)) doneView.removeAttribute('aria-describedby')
      else doneView.setAttribute('aria-describedby', 'signOutWarning')
      show(doneView)
      doneView.focus()
      finishing = false
    }

    const changePassword = async () => {
      const newPassword = password.value
      const thisVisit = visit

      // The token works once: after a successful verify, retries reuse the session
      if (!accessToken) {
        const res = await authRequest('POST', 'verify', { type: 'recovery', token_hash: tokenHash })
        if (visit !== thisVisit) return
        if (res.status === 403 || res.code === 'otp_expired') {
          showInvalid()
          invalidView.focus()
          return
        }
        if (res.status === 429) {
          fail('Too many attempts. Wait a minute and try again.')
          return
        }
        const token = isOk(res) && res.data && typeof res.data.access_token === 'string' ? res.data.access_token : ''
        if (!token && (isLost(res) || isOk(res))) {
          fail("We couldn't confirm your reset link, and it may already be used. Try again once. If that doesn't work, you need a new link.", NEW_LINK)
          return
        }
        if (!token) {
          fail("We couldn't check your reset link. Check your connection and try again.")
          return
        }
        accessToken = token
        tokenHash = ''
      }

      sending = true
      const res = await authRequest('PUT', 'user', { password: newPassword }, accessToken)
      sending = false
      if (visit !== thisVisit) return

      // If any earlier try with this password went unconfirmed, "same password"
      // means it is already the current one
      if (isOk(res) || (res.code === 'same_password' && unconfirmed.has(newPassword))) {
        await finish()
        return
      }
      if (isLost(res)) {
        unconfirmed.add(newPassword)
        maybeChanged = true
      }

      if (res.code === 'same_password') {
        // After leaving the page, earlier passwords are forgotten: this may be one of them
        failField(password, maybeChanged && !unconfirmed.size
          ? "That may already be your password from an earlier try. Choose a different one to finish and sign out your other devices."
          : 'Choose a password that is different from your current one.')
      } else if (res.code === 'weak_password') {
        failField(password, 'That password is too easy to guess. Choose a stronger one.' +
          (maybeChanged ? ' Your earlier try may have worked.' : ''))
      } else if (res.status === 401 || res.status === 403) {
        showInvalid()
        invalidView.focus()
      } else if (res.status === 429) {
        fail('Too many attempts. Wait a minute and try again.')
      } else if (maybeChanged) {
        fail("We couldn't confirm that your password changed. Press Change password to try again, or contact hello@fathomblueco.com.")
      } else {
        fail("We couldn't change your password. Try again, or contact hello@fathomblueco.com.")
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (busy) return

      clearInvalid(password)
      clearInvalid(confirm)
      const error = localError()
      if (error) {
        failField(error[0], error[1])
        return
      }

      busy = true
      setBusy(button, [password, confirm], true)
      button.textContent = 'Changing…'
      setMessage(message, 'info', 'Changing your password…')

      await changePassword()

      busy = false
      setBusy(button, [password, confirm], false)
      button.textContent = label
    })

    // A second email link opened in this tab changes only the hash, without a reload
    window.addEventListener('hashchange', () => {
      if (!window.location.hash) return
      if (busy) {
        // Keep the running change; only take the token out of the address bar
        history.replaceState(null, '', window.location.pathname)
        return
      }
      readToken()
      if (formView.hidden) invalidView.focus()
      else password.focus()
    })

    // Leaving the page, not switching tab or app: nothing typed or in memory may
    // come back if the browser restores the page from its back/forward cache
    window.addEventListener('pagehide', () => {
      if (!finishing && !formView.hidden) {
        cleared = true
        visit += 1
        if (sending) maybeChanged = true
        if (busy && activeRequest) activeRequest.abort()
      }
      clearSecrets()
      unconfirmed.clear()
    })

    window.addEventListener('pageshow', (event) => {
      if (!event.persisted || !cleared) return
      invalidText.textContent = maybeChanged
        ? "We couldn't confirm that your password changed. Try signing in to the Fathom Blue app with the new password you chose. If that doesn't work, open the link in your email again or request a new one."
        : 'For your security, this page was cleared when you left it. Open the link in your email again or request a new one.'
      show(invalidView)
      invalidView.focus()
    })

    readToken()
  }

  const forgotForm = document.getElementById('forgotForm')
  const resetForm = document.getElementById('resetForm')
  if (forgotForm) initForgot(forgotForm)
  if (resetForm) initReset(resetForm)

  // Last, so the message stays if anything above fails
  document.getElementById('loadFallback').hidden = true
})()
