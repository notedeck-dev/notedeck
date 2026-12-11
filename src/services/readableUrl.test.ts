import { describe, expect, it } from 'vitest'
import { punycodeToUnicode, readableUrl } from './readableUrl'

describe('punycodeToUnicode', () => {
  it('xn-- で始まるラベルを元の文字に戻す', () => {
    expect(punycodeToUnicode('xn--68j5e377y.com')).toBe('荒らし.com')
    expect(punycodeToUnicode('xn--eckwd4c7cu47r2wf.jp')).toBe('ドメイン名例.jp')
  })

  it('ASCII が混ざるラベルも戻す', () => {
    expect(punycodeToUnicode('xn--mnchen-3ya.de')).toBe('münchen.de')
  })

  it('大文字の接頭辞も戻す', () => {
    expect(punycodeToUnicode('XN--68J5E377Y.com')).toBe('荒らし.com')
  })

  it('ASCII だけの host はそのまま返す', () => {
    expect(punycodeToUnicode('example.com')).toBe('example.com')
  })

  it('壊れた punycode のラベルはそのまま返す', () => {
    expect(punycodeToUnicode('xn--!!!.com')).toBe('xn--!!!.com')
    expect(punycodeToUnicode('xn--.com')).toBe('xn--.com')
  })
})

describe('readableUrl', () => {
  it('punycode の host を日本語で表示する (#1474)', () => {
    expect(readableUrl('https://xn--68j5e377y.com/')).toBe(
      'https://荒らし.com/',
    )
  })

  it('percent-encoding された path / query / hash を読める形に戻す', () => {
    expect(
      readableUrl(
        'https://ja.wikipedia.org/wiki/%E7%8C%AB?q=%E7%8A%AC#%E9%B3%A5',
      ),
    ).toBe('https://ja.wikipedia.org/wiki/猫?q=犬#鳥')
  })

  it('区切りの意味を持つ文字 (%2F など) は戻さない', () => {
    expect(readableUrl('https://example.com/a%2Fb?x=%26')).toBe(
      'https://example.com/a%2Fb?x=%26',
    )
  })

  it('port と userinfo は保ったまま host だけ戻す', () => {
    expect(readableUrl('https://user@xn--68j5e377y.com:8443/x')).toBe(
      'https://user@荒らし.com:8443/x',
    )
  })

  it('戻すものが無い URL は 1 文字も変えない', () => {
    expect(readableUrl('https://example.com')).toBe('https://example.com')
    expect(readableUrl('https://example.com/a?b=c#d')).toBe(
      'https://example.com/a?b=c#d',
    )
  })

  it('壊れた percent-encoding はその部分をそのまま返す', () => {
    expect(readableUrl('https://example.com/%E7%8C')).toBe(
      'https://example.com/%E7%8C',
    )
  })

  it('URL の形をしていない文字列はそのまま返す', () => {
    expect(readableUrl('not a url')).toBe('not a url')
  })
})
