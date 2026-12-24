# Design

How the app looks and why (redesign of 2026-12-23). The look comes from what the School already has on the desk: an exercise book, a pen, a blackboard, and the yard at the end of the day.

## The idea

- **Light mode is an exercise book.** Warm paper, sepia ink, violet school ink (mực tím) for what can be pressed, the teacher's red pen for errors, the open tab and the current screen. Rules between rows are the violet of ô ly paper.
- **Dark mode is the blackboard.** Board green, chalk white, yellow chalk for what can be pressed.
- **Sunlight marks now.** The current period is the row the sun falls on (`--color-select`).
- **Every screen opens with one school object**: the drum for Hôm nay, two pupils at a desk for Điểm danh, the open register for Sổ điểm, the loudspeaker for Thông báo, the blackboard for Thời khóa biểu, a pile of books for Số tiết các môn, a father with a bicycle for Học tập. The dog asleep means there is nothing to do.

## Rules

- Hand-drawn lines go on frames, screen heads and empty states. Fields and buttons only get uneven corners; tables, focus rings and numbers stay plain, so dense screens stay readable.
- Titles are set in Charm (thick and thin strokes, full Vietnamese), everything else in Be Vietnam Pro. Charm is never used under 24px.
- Tokens are in `frontend/src/styles/tokens.css`; the dark values are there twice (chosen, and followed from the system): change both.
- `sketch` (a drawn frame), `pen-under` (a pen stroke below) and `o-ly` (the ruling) are utilities in `app.css`. A new screen starts with `PageHead`.
- The timetable is written on a blackboard in both modes: `data-mode="dark"` on an element gives everything inside it the dark tokens, and `board` is the wooden frame and the six chalks (`--chalk-0` to `--chalk-5`). A chalk only helps the eye; the subject is always written. The week reads as text, and a period opens its form when pressed. Below `md` it shows one day at a time.
- The header scrolls away on phones, where it takes four rows, and sticks from `sm` up. Its links share the row of the School's name from `xl`; the principal board has eight, which keep a row of their own up to `2xl`.

## The pictures

Drawn by code: `frontend/art/` holds a small brush kit on Canvas 2D (`ink`, `wash`, `shape`, `leaves`), the people, the schoolyard and the small drawings. `node art/render.mjs [name ...]` (in `frontend/`, needs a local Chrome) writes them to `src/art/`, which is committed. A layer can be replaced by a painted file of the same name and size.

The scene behind `/login` and `/activate` is those layers stacked by `SchoolScene` and moved in `scene.css`: transform, opacity and frame strips only, no WebGL. Light falls in three broad, soft-edged bands, never thin beams. At rest it is a finished still, which is what reduced motion shows; "Dừng hình" stops it for everyone else. It replaces the Three.js scene of the `login-scene` branches, which was never merged.

## The reference

Look: loose ink and watercolour on white paper, low evening sun. Taken from a short film by Keshiaiart (https://www.facebook.com/share/v/152aSQZS37q/); its frames are not in this public repo. What was taken is the handling, not the characters or the town:

- Ink swells, thins and breaks. Near things have a near-black line, far things a thin sepia one.
- Washes stop short of the line and leave a sliver of paper on the lit side.
- Flowers come in flat sprays at the top and outer edge of the crown, never dots spread evenly.
- Leaves are blots and short pen ticks, never an outlined ball.
- Shadows are long, violet-brown, and all run from one sun.
- One saturated red in a pale ochre and green picture: here the scarf, the flag and the phượng flowers.
