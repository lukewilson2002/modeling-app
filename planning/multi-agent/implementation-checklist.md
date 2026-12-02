# Multi-agent layout checklist

Source: all three pages of Notebook 12-2026-12-01-18-07.pdf, plan.txt,
and Lee's follow-up instructions. This checklist extends the existing branch.

## App controls and header

- [x] Put the Zoo Home link, user avatar/menu, and Settings together at the top left,
      in that order, on both Home and the modeling page (PDF pages 1-3).
- [x] Keep the project/file menu and undo/redo after the app controls, with a visible
      boundary between app controls and project controls (PDF pages 1-2).
- [x] Keep Commands, Publish, and Share at the top right (PDF pages 1-3).
- [x] Remove the duplicate Settings entry from the bottom status bar.
- [x] Make the avatar dropdown open into the viewport from its new left position.
- [x] Verify Settings and Home navigation from both Home and an open project.
- [x] Retain environment/version/network items at bottom left and modeling/help
      items at bottom right; the sketch leaves that status bar in place.

## Projects, conversations, and scene

- [x] Label the expanded pane with the elephant logo and Zookeeper; show only
      the logo in the compact pane (Lee's final naming instruction).

- [x] Reserve space for a compact project thumbnail rail.
- [x] Expand the full project list on hover; only the extra width overlays the
      workspace. Collapse on pointer leave and support keyboard access.
- [x] Preserve large thumbnails, three summaries beside each thumbnail, inline
      Show more, scrolling, and the top/bottom and right shadows (PDF pages 1-2).
- [x] Make thumbnail selection open the project's most recent conversation;
      clicking the same selected conversation again closes it (PDF page 1).
- [x] Place the conversation beside the rail in the main workspace, reserving
      actual width so the scene and its tools resize rather than sit underneath.
- [x] Keep the normal modeling panes and their controls on the right.
- [x] Keep question previews and reply choices as overlays (PDF page 2).
- [x] Preserve the running conversation and websocket when hovering or collapsing.

## Home and existing multi-agent behavior

- [x] Recheck Home thumbnails and saved summary bullets against PDF page 3.
- [x] Audit the sketch's Show more behavior for longer Home summary lists.
- [x] Preserve Home library grouping, project search/sort, notices, and footer links.
- [x] Preserve app-owned Zookeeper sessions, project switching, correct-project
      writes, one-conversation write locks, and last-message status behavior.

## Execution and verification

1. Complete the header/control and workspace ownership audit before implementation.
2. Add regression coverage for control placement/navigation and scene geometry.
   The hover test already fails on the existing fixed-width rail as expected.
3. Implement the normal workspace layout and hover expansion, then move app controls.
4. Run affected component/registry tests, TypeScript, lint, and formatting checks.
5. Run headed browser workflows in Xephyr; inspect Home and modeling screenshots,
   expanded/collapsed rail, conversation open/closed, Settings, and avatar menu.
6. Record and review updated app video, then share it in #jordanandlee under the
   existing authorization. Commit locally and open the final branch review.

Verified with `make verify`, 95 tests across the affected component and registry
suites, and headed Chrome workflows for app controls, hover/scene sizing, completed
prompts, and saved conversations. The recorded demo uses the actual app with a
prepared box model, visible pointer/clicks, and captions.

Video shared in #jordanandlee:
https://kittycadworkspace.slack.com/files/U069720D8HL/F0CNMJ0F2RY/zookeeper-hover-workspace.mp4
