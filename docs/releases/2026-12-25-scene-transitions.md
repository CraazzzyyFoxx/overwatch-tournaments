# A transition between the scenes in OBS: release note

Two doors in the colour of the style cover the change of scenes, with the community's logo between them. OBS plays them
as a stinger, a transparent video on the caster's computer, so they cover the camera and the names as well and work
however the scene is switched. It builds on [tournament broadcasts in OBS](2026-12-24-obs-cast.md). The guide for
organizers and casters is `/docs/organizers/broadcast`.

| What | Where |
| --- | --- |
| "Download the transition". The browser makes the video itself; it needs Chrome or Edge | caster's panel, "OBS setup" |
| The scene file names the transition. OBS finds it when both files are in one folder at the import; on a Mac it asks for the file | the same place |
| A picture instead of the logo, or a video of the community's own: `transition` in the style document | scene editor, nothing selected |
| Texts, maps and rosters come in one after another once the doors open; `motion` in the style turns it off | the scenes |
| The panel switches the scene once. Every open scene page used to ask OBS, and since 32.1 OBS ends a running transition when it is asked again | the scenes |

Casters who have the scenes in OBS already keep them and add only the transition by hand. The entrance and the fix come
to them by themselves. A transition in OBS does not follow the style: after an edit it is downloaded again, and its
transition point set anew.

## Deploy

Release as usual, all services from one tag: the older `stream-svc` refuses a style with a transition. There is no
migration.

## After the deploy

No automated test covers OBS itself. On a Windows computer with OBS 32.1 or newer:

1. Download both files from "OBS setup" into one folder and import the scene file. OBS does not ask about missing files,
   and **Kacheli Transition** is chosen under **Scene Transitions**.
2. Switch scenes from the panel, with a hotkey and in OBS. The doors close and open every time, and the scene changes
   while they are shut.
3. The texts of the new scene come in when the doors open. With **Cut** chosen in OBS they are simply there.
4. Choose a WebM of your own in a style, set its scene change, save, and repeat the first two steps.

## Rollback

The previous release cannot read a style that was saved with a transition: its scenes would stay empty. Take the
transition out of the styles first, then deploy the previous tag:

```sql
UPDATE stream.cast_style SET document = document - 'transition' WHERE document ? 'transition';
```

The scenes and the transitions in casters' OBS keep working.
