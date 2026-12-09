// 原文 ja.ts から訳した時点のハッシュ。docs-lint が訳の置き去りを検出する (#1145)
// sourceHash: 4bb4ec1e717c

import type { Messages } from './ja'

const ko: Messages = {
  nav: {
    docs: '문서',
    why: '특징',
    features: '기능',
    download: '다운로드',
    menu: '메뉴',
    colorMode: '색상 모드 전환',
    language: '언어',
    top: '맨 위로',
  },
  release: {
    latest: '최신 릴리스 보기',
    released: (tag: string) => `${tag} 릴리스`,
  },
  hero: {
    desc: '당신의 Misskey가 깃드는 덱.',
    download: '다운로드',
    tryGuest: '로그인 없이 써 보기',
    screenshotAlt: 'NoteDeck의 덱 화면 — 칼럼을 가로로 나란히 배치한 레이아웃',
    screenshotMobileAlt: '스마트폰용 NoteDeck — 칼럼을 하나씩 표시',
    columns: [
      '홈',
      '로컬',
      '소셜',
      '글로벌',
      '알림',
      '멘션',
      '검색',
      '리스트',
      '안테나',
      '채널',
      '채팅',
      '클립',
      '즐겨찾기',
      '롤',
      '드라이브',
      '갤러리',
      '이모지',
      '연합',
      '차트',
      'AI',
      '위젯',
      'Play',
      '페이지',
      'API 콘솔',
      '스트림',
      '플러그인',
      '테마',
      '쿼리',
      '메모',
      '업적',
    ],
  },
  keyFeatures: [
    {
      title: '모든 서버를 한 화면에',
      lead: '알림, 타임라인, 검색을 ',
      leadStrong: '계정을 넘나들며 한꺼번에.',
    },
    {
      title: '본 노트는 손안에 남습니다',
      lead: '지나간 노트를 ',
      leadStrong: '앱이 자동으로 기억합니다.',
    },
    {
      title: '가볍고 빠르게',
      lead: '브라우저가 아닌 ',
      leadStrong: 'Rust로 만든 네이티브 앱.',
    },
  ],
  getStarted: {
    title: 'NoteDeck 시작하기',
    download: { title: '설치하기', button: '다운로드' },
    docs: { title: '사용법 알아보기', button: '문서' },
    store: { title: '꾸미기와 확장', button: '스토어' },
    dev: { title: '개발에 참여하기', button: 'GitHub' },
  },
  notFound: {
    title: '페이지를 찾을 수 없습니다',
    desc: 'URL이 바뀌었거나 아직 없는 페이지입니다.',
    home: '홈으로',
    report: '문제 신고',
  },
  intro: {
    prev: '이전 스크린샷',
    next: '다음 스크린샷',
    title: '사실 이건 "IDE"입니다',
    descHtml:
      'NoteDeck의 정체는 <strong>Misskey 통합 덱 환경</strong> (Integrated Deck Environment). 타임라인을 바라보기만 하는 "클라이언트"가 아니라, 여러 서버를 묶고, 흘러간 노트를 손안에 남기고, 확장과 AI로 나만의 도구로 키워 가는 환경입니다.',
  },
  useCases: {
    title: '이렇게 쓸 수 있습니다',
    items: [
      { label: 'Multi', title: '여러 서버를 함께 쓰며 알림과 타임라인을 한데 모아 따라가기' },
      { label: 'Keep', title: '흘러간 노트를 손안에 남기고 나중에 전문 검색으로 되찾기' },
      { label: 'Watch', title: '로그인 없이 공개 타임라인과 커스텀 이모지를 둘러보기' },
      { label: 'Hack', title: 'API를 들여다보고 플러그인과 AI로 덱을 나만의 도구로 키우기' },
    ],
  },
  free: {
    title: 'NoteDeck은 언제나 무료이며 오픈',
    desc: 'NoteDeck은 AGPL-3.0으로 공개된 오픈 소스 소프트웨어입니다. 누구나 무료로 쓰고, 소스 코드를 읽고, 손볼 수 있습니다. Misskey 본가와 같은 Vue 3 + TypeScript이므로 본가 코드를 읽을 수 있는 분이라면 그대로 읽을 수 있습니다.',
    github: 'View GitHub',
    sponsor: 'Sponsor',
  },
  features: {
    title: '기능',
    desc: '덱의 기본과 데스크톱이기에 가능한 도구들.',
    deck: {
      chip: '덱 UI',
      title: '자유롭게 배치하는 나만의 레이아웃',
      body: '홈, 로컬, 알림, 검색, 리스트, 안테나, 채널, 채팅 — 어떤 칼럼이든 가로로 나란히 놓고 한눈에 볼 수 있습니다. 너비는 드래그로 자유롭게 조절하고, 배치는 "프로파일"로 저장해 클릭 한 번으로 전환합니다.',
      list: [
        '40종류 이상의 칼럼 타입',
        '여러 계정의 알림과 검색을 통합 표시',
        '칼럼을 팝아웃해 별도 창으로',
        'PiP (항상 위에 표시되는 작은 창)로 멀티 모니터 활용',
      ],
    },
    offline: {
      chip: '오프라인에서도',
      title: '흘러간 노트도 여기에 남습니다',
      body: '타임라인에 흘러온 노트는 로컬 SQLite에 자동으로 쌓입니다. 서버에서 노트가 사라져도, 연합이 끊겨도 손안의 데이터는 계속 남습니다.',
      list: [
        '전문 검색으로 지난 노트를 순식간에 발견',
        '오프라인 모드로 전환해 배터리 절약',
        'DB 파일 하나를 복사해 통째로 백업',
        '서버가 사라져도 게시물은 손안에 남음',
      ],
    },
    security: {
      chip: '안심',
      title: '로그인 정보는 OS가 지킵니다',
      body: '계정의 열쇠가 되는 토큰은 브라우저 저장소가 아니라 OS 키체인 (macOS Keychain, Windows 자격 증명 관리자 등)에 암호화해 보관합니다. 앱 안에 평문으로 두지 않는 설계입니다.',
      list: [
        'OS 키체인에 암호화해 보관',
        '다 쓴 토큰은 메모리에서도 삭제',
        '로컬 API는 외부 웹사이트의 접근을 차단',
      ],
      policyHtml:
        '대책의 자세한 내용은 <a href="https://github.com/notedeck-dev/notedeck/blob/main/SECURITY.md">SECURITY</a>에 공개되어 있습니다',
    },
  },
  more: {
    keyboard: {
      title: '키보드만으로 완결',
      body: '명령 팔레트 (Ctrl+K)에서 30개 이상의 명령을 검색하고 실행합니다. 키 바인딩은 모두 사용자 지정할 수 있습니다.',
    },
    forks: {
      title: '포크도 지원',
      body: 'Misskey 본가와 Misskey라는 이름을 계속 쓰는 포크를 지원합니다. 서버 종류는 자동으로 판별하고, 포크 고유의 타임라인도 그대로 쓸 수 있습니다.',
    },
    appearance: {
      title: '외관은 내 취향대로',
      body: 'Misskey 테마를 그대로 쓸 수 있고, 덱 배경 화면도 설정할 수 있습니다. 다크/라이트 자동 전환, 제스처 조작, OS 네이티브 알림도 지원합니다.',
    },
  },
  ide: {
    title: 'IDE로서의 얼굴',
    desc: '닫힌 상자가 아닌 열린 상자. 출하 시의 기능으로 끝나지 않고, 쓰는 사람의 손으로 넓혀 가기 위해.',
    store: {
      title: '스토어에서 꾸미고 기능을 더하기',
      strong: '플러그인, 테마, 위젯을 클릭 한 번으로. ',
      bodyHtml:
        '전용 스토어 <a href="https://store.notedeck.io">MisStore</a>에서 바로 설치하고, 계정마다 켜고 끌 수 있습니다. AiScript 에디터와 라이브 미리보기도 내장되어 있어 직접 만든 것이 그 자리에서 동작합니다.',
    },
    ai: {
      title: 'AI가 덱에 산다',
      strong: '요약도 게시도 리액션도 맡길 수 있는 파트너. ',
      body: 'AI 채팅 전용 칼럼과 함께 노트 메뉴에서 바로 AI 액션을 쓸 수 있습니다. 무언가를 쓰기 전에는 반드시 확인을 구하므로 멋대로 움직이지 않습니다. 자리를 비운 동안의 정기 점검도 맡길 수 있습니다. Anthropic, OpenAI, xAI, Google, OpenRouter 등에서 자유롭게 고를 수 있습니다. 사용 여부는 선택 사항 — 자신의 API 키를 연결했을 때만 활성화되며, 없어도 다른 기능은 모두 쓸 수 있습니다.',
    },
    extend: {
      title: '직접 확장할 수 있습니다',
      strong: '새 명령을 쓰면 그 자리에서 덱의 기능이 됩니다. ',
      body: 'AiScript로 쓴 명령은 바로 명령 팔레트에 올라가고, AI의 도구로도 쓸 수 있습니다. 번역, 날씨, GitHub 등 외부 서비스도 가져올 수 있습니다. 키가 필요한 서비스도 안전하게 등록할 수 있으며, 그 내용이 AI에게 보이는 일은 없습니다.',
    },
  },
  download: {
    title: '다운로드',
    desc: '사용하는 환경에 맞춰 설치하세요',
    comingSoon: 'Coming soon',
    unsigned:
      'Windows / macOS 버전의 설치 프로그램은 아직 코드 서명 없이 배포하고 있어, 처음 실행할 때 "알 수 없는 게시자" 경고가 표시됩니다. Windows는 Microsoft Store에서 설치하면 경고가 나오지 않습니다.',
    unsignedLink: '경고를 없애기 위해 협력을 부탁드립니다',
    packageManagers: '패키지 관리자',
    copied: 'copied!',
    clickToCopy: 'click to copy',
    storeTitle: '경고 없이 스토어에서 전하기 위해',
    storeLead:
      '서명 경고를 없애는 것도, 스토어에 배포하는 것도 남은 것은 절차뿐입니다. 힘을 보태 주세요.',
    star: {
      title: 'GitHub에서 Star 누르기',
      body:
        'Windows 무료 코드 서명은 인지도 부족으로 보류되었습니다. Star가 늘면 다시 신청할 수 있습니다.',
      button: 'GitHub에서 Star',
    },
    beta: {
      title: '베타 테스터 모집',
      body:
        'Google Play에 공개하려면 12명 이상이 14일 연속으로 참여하는 테스트가 필요합니다.',
      button: '테스터 지원하기',
    },
    sponsor: {
      title: '개발 후원하기',
      body:
        'Google Play와 Apple 개발자 계정 비용에 사용합니다. macOS 경고를 없애는 데도 필요합니다.',
      button: 'GitHub Sponsor',
    },
  },
}

export default ko
