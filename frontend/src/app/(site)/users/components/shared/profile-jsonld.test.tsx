import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { User, UserProfile } from "@/types/user.types";

import { ProfileJsonLd } from "./profile-jsonld";

const NAME = "</script><script>alert(1)</script><!--";

describe("ProfileJsonLd", () => {
  it("keeps a name with markup inside the JSON", () => {
    const html = renderToStaticMarkup(
      <ProfileJsonLd
        user={{ id: 1, name: NAME } as User}
        profile={{ roles: [], tournaments_count: 0 } as unknown as UserProfile}
        url="https://owt.example/users/1"
      />
    );

    const body = html.slice(html.indexOf(">") + 1, html.lastIndexOf("</script>"));
    expect(body).not.toContain("<");
    expect(JSON.parse(body)["@graph"][1].name).toBe(NAME);
  });
});
