// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MfmFunctionTable from './MfmFunctionTable.vue'
import { MFM_PLAYGROUND_FUNCTION_ROWS } from './mfmPlaygroundSamples'

const global = { stubs: { MkMfm: true } }

describe('MfmFunctionTable', () => {
  it('insertable のとき、構文を押すとその構文を insert で伝える', async () => {
    const wrapper = mount(MfmFunctionTable, {
      props: { insertable: true },
      global,
    })
    const buttons = wrapper.findAll('tbody button')
    expect(buttons).toHaveLength(MFM_PLAYGROUND_FUNCTION_ROWS.length)
    await buttons[1]?.trigger('click')
    expect(wrapper.emitted('insert')).toEqual([
      [MFM_PLAYGROUND_FUNCTION_ROWS[1]],
    ])
  })

  it('insertable でなければ構文はただの文字 (押せない)', () => {
    const wrapper = mount(MfmFunctionTable, { global })
    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(wrapper.findAll('tbody code')).toHaveLength(
      MFM_PLAYGROUND_FUNCTION_ROWS.length,
    )
  })
})
