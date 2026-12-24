import type {
  MapVetoMode,
  PickBanKind,
  PickBanRuleset,
  PickBanRulesetStep
} from "@/types/tournament.types";

// Canonical discipline presets and the four distinct saved hero orders; omit only repeated defaults below.
const defaults = {
  count: 1,
  min: null,
  blind: false,
  target: null,
  lifetime: null,
  timer_seconds: null,
  on_timeout: null,
  dispute: { enabled: false, max: 0 },
  eligible: {},
  constraints: []
} satisfies Partial<PickBanRulesetStep>;

export const orders: Record<string, [string, PickBanKind, MapVetoMode, PickBanRuleset]> = {
  hero_classic: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 }
          ]
        }
      ]
    }
  ],
  hero_protect_ban: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "protect1", action: "protect", actors: "first" },
            { ...defaults, id: "protect2", action: "protect", actors: "second" },
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "first", lifetime: 1 }
          ]
        }
      ]
    }
  ],
  hero_blind_2: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "blind2",
              action: "ban",
              actors: "both",
              count: 2,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 }
            }
          ]
        }
      ]
    }
  ],
  hero_role_bans: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "blind3",
              action: "ban",
              actors: "both",
              count: 3,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 },
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "step", group: null } }
              ]
            }
          ]
        }
      ]
    }
  ],
  hero_anti_one_trick: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "map1",
          name: "Map 1",
          when: { type: "map_index", params: { op: "==", value: 1 } },
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "blind2",
              action: "ban",
              actors: "both",
              count: 2,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 }
            }
          ]
        },
        {
          id: "map2plus",
          name: "Map 2+",
          when: { type: "map_index", params: { op: ">=", value: 2 } },
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "perplayer5",
              action: "ban",
              actors: "both",
              count: 5,
              blind: true,
              target: "opponent_player",
              lifetime: 2,
              dispute: { enabled: true, max: 1 },
              eligible: { type: "target_role_match", params: {} },
              constraints: [{ type: "one_per_target", params: {} }]
            }
          ]
        }
      ]
    }
  ],
  map_loser_new_mode: [
    "overwatch",
    "map",
    "progressive",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        {
          id: "first_map",
          name: null,
          when: { type: "map_index", params: { op: "==", value: 1 } },
          pool_filter: {},
          generator: null,
          steps: [{ ...defaults, id: "pick_first", action: "pick", actors: "first" }]
        },
        {
          id: "next_maps",
          name: null,
          when: {},
          pool_filter: { NOT: { type: "group_picked_by", params: { by: "any", scope: "series" } } },
          generator: null,
          steps: [{ ...defaults, id: "pick_loser", action: "pick", actors: "loser_prev" }]
        }
      ]
    }
  ],
  map_bracket: [
    "overwatch",
    "map",
    "pool",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        { id: "main", name: null, when: {}, pool_filter: {}, generator: "bracket", steps: [] }
      ]
    }
  ],
  map_slot_veto: [
    "overwatch",
    "map",
    "slots",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        { id: "main", name: null, when: {}, pool_filter: {}, generator: "slot_veto", steps: [] }
      ]
    }
  ],
  map_by_map: [
    "overwatch",
    "map",
    "progressive",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        {
          id: "first_map",
          name: null,
          when: { type: "map_index", params: { op: "==", value: 1 } },
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban_a", action: "ban", actors: "first" },
            { ...defaults, id: "ban_b", action: "ban", actors: "second" },
            { ...defaults, id: "pick_first", action: "pick", actors: "first" }
          ]
        },
        {
          id: "next_maps",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [{ ...defaults, id: "pick_loser", action: "pick", actors: "loser_prev" }]
        }
      ]
    }
  ],
  lol_side_selection: [
    "lol",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 90,
      on_timeout: "random_fill",
      phases: [
        {
          id: "side_selection",
          name: "Side selection",
          when: {},
          pool_filter: {},
          generator: null,
          steps: [{ ...defaults, id: "choose_side", action: "side_pick", actors: "first" }]
        }
      ]
    }
  ],
  lol_draft: [
    "lol",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "draft",
          name: "Draft",
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "choose_side",
              action: "side_pick",
              actors: "first",
              timer_seconds: 60
            },
            { ...defaults, id: "ban1", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban5", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban6", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "pick7", action: "pick", actors: "side:blue", member: "next" },
            { ...defaults, id: "pick8", action: "pick", actors: "side:red", member: "next" },
            { ...defaults, id: "pick9", action: "pick", actors: "side:red", member: "next" },
            { ...defaults, id: "pick10", action: "pick", actors: "side:blue", member: "next" },
            { ...defaults, id: "pick11", action: "pick", actors: "side:blue", member: "next" },
            { ...defaults, id: "pick12", action: "pick", actors: "side:red", member: "next" },
            { ...defaults, id: "ban13", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban14", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban15", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban16", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "pick17", action: "pick", actors: "side:red", member: "next" },
            { ...defaults, id: "pick18", action: "pick", actors: "side:blue", member: "next" },
            { ...defaults, id: "pick19", action: "pick", actors: "side:blue", member: "next" },
            { ...defaults, id: "pick20", action: "pick", actors: "side:red", member: "next" }
          ]
        }
      ]
    }
  ],
  lol_captains: [
    "lol",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "draft",
          name: "Draft",
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "choose_side",
              action: "side_pick",
              actors: "first",
              timer_seconds: 60
            },
            { ...defaults, id: "ban1", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban5", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban6", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "pick7", action: "pick", actors: "side:blue" },
            { ...defaults, id: "pick8", action: "pick", actors: "side:red" },
            { ...defaults, id: "pick9", action: "pick", actors: "side:red" },
            { ...defaults, id: "pick10", action: "pick", actors: "side:blue" },
            { ...defaults, id: "pick11", action: "pick", actors: "side:blue" },
            { ...defaults, id: "pick12", action: "pick", actors: "side:red" },
            { ...defaults, id: "ban13", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban14", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "ban15", action: "ban", actors: "side:red", lifetime: 1 },
            { ...defaults, id: "ban16", action: "ban", actors: "side:blue", lifetime: 1 },
            { ...defaults, id: "pick17", action: "pick", actors: "side:red" },
            { ...defaults, id: "pick18", action: "pick", actors: "side:blue" },
            { ...defaults, id: "pick19", action: "pick", actors: "side:blue" },
            { ...defaults, id: "pick20", action: "pick", actors: "side:red" },
            {
              ...defaults,
              id: "assign",
              action: "assign",
              actors: "both",
              count: 5,
              timer_seconds: 90
            }
          ]
        }
      ]
    }
  ],
  deadlock_hero_bans: [
    "deadlock",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "second", lifetime: 1 }
          ]
        }
      ]
    }
  ],
  deadlock_bans_pick: [
    "deadlock",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "second", lifetime: 1 },
            {
              ...defaults,
              id: "pick",
              action: "pick",
              actors: "both",
              timer_seconds: 60,
              member: "each"
            }
          ]
        }
      ]
    }
  ],
  deadlock_bans_pick_turns: [
    "deadlock",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban3", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "pick1", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick2", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick3", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick4", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick5", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick6", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick7", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick8", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick9", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick10", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick11", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick12", action: "pick", actors: "first", member: "next" }
          ]
        }
      ]
    }
  ],
  deadlock_two_phase_draft: [
    "deadlock",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "pick1", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick2", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick3", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick4", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick5", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick6", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "ban3", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "pick7", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick8", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick9", action: "pick", actors: "first", member: "next" },
            { ...defaults, id: "pick10", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick11", action: "pick", actors: "second", member: "next" },
            { ...defaults, id: "pick12", action: "pick", actors: "first", member: "next" }
          ]
        }
      ]
    }
  ],
  marvel_rivals_mrc_ban_lock: [
    "marvel_rivals",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 30,
      on_timeout: "random_fill",
      phases: [
        {
          id: "main",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban2", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "protect1", action: "protect", actors: "second" },
            { ...defaults, id: "protect2", action: "protect", actors: "first" },
            { ...defaults, id: "ban3", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban4", action: "ban", actors: "second", lifetime: 1 },
            { ...defaults, id: "protect3", action: "protect", actors: "second" },
            { ...defaults, id: "protect4", action: "protect", actors: "first" },
            { ...defaults, id: "ban5", action: "ban", actors: "first", lifetime: 1 },
            { ...defaults, id: "ban6", action: "ban", actors: "second", lifetime: 1 }
          ]
        }
      ]
    }
  ],
  valorant_vct_bo1: [
    "valorant",
    "map",
    "pool",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        {
          id: "bo1",
          name: null,
          when: { type: "best_of", params: { op: "==", value: 1 } },
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "ban1", action: "ban", actors: "first" },
            { ...defaults, id: "ban2", action: "ban", actors: "second" },
            { ...defaults, id: "ban3", action: "ban", actors: "first" },
            { ...defaults, id: "ban4", action: "ban", actors: "second" },
            { ...defaults, id: "ban5", action: "ban", actors: "first" },
            { ...defaults, id: "ban6", action: "ban", actors: "second" },
            { ...defaults, id: "side", action: "side_pick", actors: "first" },
            { ...defaults, id: "decider", action: "decider", actors: "system" }
          ]
        }
      ]
    }
  ],
  saved_15: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 180,
      on_timeout: "random_fill",
      phases: [
        {
          id: "lane0",
          name: null,
          when: { params: { op: "==", value: 1 }, type: "map_index" },
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "lane0m0",
              action: "ban",
              actors: "both",
              count: 2,
              blind: true,
              lifetime: 1,
              dispute: { enabled: true, max: 1 }
            }
          ]
        },
        {
          id: "lane1",
          name: null,
          when: { params: { op: ">=", value: 2 }, type: "map_index" },
          pool_filter: {
            AND: [{ NOT: { params: { by: "any", scope: "previous_round" }, type: "banned_by" } }]
          },
          generator: null,
          steps: [
            {
              ...defaults,
              id: "lane1m0",
              action: "ban",
              actors: "both",
              count: 5,
              blind: true,
              target: "opponent_player",
              lifetime: 2,
              dispute: { enabled: true, max: 1 },
              eligible: { params: {}, type: "target_role_match" },
              constraints: [{ type: "one_per_target", params: {} }]
            }
          ]
        }
      ]
    }
  ],
  saved_16: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 120,
      on_timeout: "random_fill",
      phases: [
        {
          id: "lane0",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "lane0m0",
              action: "ban",
              actors: "first",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } }
            },
            {
              ...defaults,
              id: "lane0m1",
              action: "ban",
              actors: "second",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } }
            }
          ]
        }
      ]
    }
  ],
  saved_17: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: null,
      on_timeout: "random_fill",
      phases: [
        {
          id: "lane0",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            { ...defaults, id: "lane0m0", action: "protect", actors: "first", lifetime: 1 },
            { ...defaults, id: "lane0m1", action: "protect", actors: "second", lifetime: 1 },
            {
              ...defaults,
              id: "lane0m2",
              action: "ban",
              actors: "first",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } }
            },
            {
              ...defaults,
              id: "lane0m3",
              action: "ban",
              actors: "second",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } }
            }
          ]
        }
      ]
    }
  ],
  saved_18: [
    "overwatch",
    "hero",
    "pool",
    {
      version: 2,
      timer_seconds: 60,
      on_timeout: "random_fill",
      phases: [
        {
          id: "lane0",
          name: null,
          when: {},
          pool_filter: {},
          generator: null,
          steps: [
            {
              ...defaults,
              id: "lane0m0",
              action: "ban",
              actors: "first",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } },
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            },
            {
              ...defaults,
              id: "lane0m1",
              action: "ban",
              actors: "second",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } },
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            },
            {
              ...defaults,
              id: "lane0m2",
              action: "protect",
              actors: "second",
              lifetime: 1,
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            },
            {
              ...defaults,
              id: "lane0m3",
              action: "ban",
              actors: "first",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } },
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            },
            {
              ...defaults,
              id: "lane0m4",
              action: "protect",
              actors: "first",
              lifetime: 1,
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            },
            {
              ...defaults,
              id: "lane0m5",
              action: "ban",
              actors: "second",
              lifetime: 1,
              eligible: { NOT: { type: "banned_by", params: { by: "self", scope: "series" } } },
              constraints: [
                { type: "max_per_group", params: { max: 1, scope: "round", group: null } }
              ]
            }
          ]
        }
      ]
    }
  ]
};
