# Scholinar — Liner Scholar AI 데스크톱 논문 독해 프로그램

Docker나 웹 브라우저 없이 **Ubuntu**와 **Windows**에 일반 응용프로그램으로 설치해 바로 사용하는 네이티브 데스크톱 논문 독해 워크스페이스입니다.

## 주요 특징

1. **라이너(Liner AI) 1:1 디자인 · 색감 · 글씨체 · 모션**
   - **Pretendard Variable** 가변 웹폰트(`PretendardVariable.woff2`) 내장으로 OS 기본 폰트와 무관하게 동일한 타이포그래피 렌더링
   - 라이너 시그니처 컬러 시스템(`#5f711f` 올리브 포인트, `#f7f8f6` 세이지 사이드바, 라운드 인셋 워크스페이스, `1.5px` 모노크롬 라인 아이콘, 스프링 모션)
   - 접기/펼치기 가능한 **좌측 확장형 사이드바**(학술 스레드, 도서관, 리서치 스킬, 최근 스레드 목록, 하단 `•••` 환경설정 메뉴)
2. **마크다운 & LaTeX 수식 깨짐 방지 스트리밍 엔진 (`KaTeX` 내장)**
   - 오프라인 `KaTeX` 수식 엔진 및 Computer Modern 수식 폰트 전체 내장 (`$...$` 인라인 수식, `$$...$$` 블록 수식, `\[...\]`, `\(...\)`)
   - 실시간 토큰 스트리밍 중 미완성 수식·굵게·코드블록·용어 태그를 자동 보정하는 **Stream-Safe Syntax Healer** 및 60fps 프레임 버퍼링
3. **깨짐 없는 PDF 뷰어 & 다단 드래그 인라인 AI 카드**
   - `PDF.js v4.10` 로컬 CMap(170종+) 및 표준 TeX/Type1 폰트 내장 + 합자(`ﬁ`, `ﬂ`, `ﬀ`) 및 줄바꿈 하이픈 자동 복원
   - PDF 드래그 플로팅 메뉴: `채팅에 추가 (Ctrl+L)` · `설명 (E)` · `번역 (T)` · `5색 하이라이트 (H)` · `댓글 (C)` · `읽어주기 (R)`
   - `[1]` 페이지 인용 배지 및 출처 링크 마우스 호버 시 페이지 본문 미리보기 툴팁 표시 + 클릭 시 즉시 이동
4. **라이너 학술 스킬 (`/스킬` 슬래시 명령어 & 상단 퀵 에이전트)**
   - `1분 핵심 읽기 (/quick-read)` · `한 문단씩 정독 (/read-paragraphs)` (PDF 현재 문단 자동 스크롤·하이라이트)
   - `인용 검증 (/citation-verify)` · `인용 추가 (/add-citations — APA/IEEE/MLA/Chicago/BibTeX)` · `원고 리뷰 (/peer-review)` · `수식·알고리즘 해부 (/math-explain)`
   - `답변을 새 문서로 저장 (.md)` 및 `마인드맵으로 시각화 (.svg)`
5. **AI 인증 & Model · Think 개별 제어 (`Ctrl + ,`)**
   - **로컬 Antigravity (`agy`) 로그인:** 브라우저 OAuth 로그인, 인증 코드 입력, 실시간 잔여 쿼터 게이지(KST 기준)
   - **Gemini API 키 직접 입력:** `agy`가 없는 Windows/Ubuntu PC에서도 Google AI Studio 키만으로 즉시 구동
   - 상단 헤더 및 설정에서 **Model**과 **Think(추론 강도)** 개별 선택 및 인라인 팝업 초고속 응답 모드 지원

---

## 설치 및 실행 (Docker 불필요)

최신 설치 파일은 [GitHub Releases](https://github.com/qownsdud/scholinar/releases/latest)에서 바로 내려받을 수 있습니다.

### Ubuntu / Debian Linux
```bash
# 시스템 정식 설치 (.deb)
sudo apt install ./scholinar_1.0.2_amd64.deb

# 또는 무설치 실행 (.AppImage)
chmod +x Scholinar-1.0.2.AppImage
./Scholinar-1.0.2.AppImage

# 소스에서 바로 실행
./run.sh
```

### Windows 10 / 11 (64-bit)
- **설치 마법사 (`.exe`):** `Scholinar-Setup-1.0.2.exe`를 내려받아 실행하면 바탕화면·시작 메뉴 바로가기와 앱 아이콘이 자동으로 적용됩니다.
