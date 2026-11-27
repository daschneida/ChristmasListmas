// Household configuration. Safe to commit: it holds names and options only,
// never gift data or keys. Edit the TODO lines, commit, and the site redeploys.

export const HOUSEHOLD = {
  // Children, in the order they appear everywhere.
  kids: ["Charlotte", "Ethan", "Audrey"],

  // The shared recipient for gifts the whole family gets (left out of the balance).
  familyRecipient: "Family",

  // Who can be marked as the buyer. TODO: replace the second name.
  buyers: ["Austin", "Wife"],

  // Gift sources. `balance: true` means the source counts toward the balance.
  // Order here is the order used in the chart and its legend.
  // TODO: replace the two grandparent placeholders with real names.
  sources: [
    { name: "Us", balance: true, kind: "us" },
    { name: "Santa", balance: true, kind: "us" },
    { name: "Grandma & Grandpa (my parents)", balance: false, kind: "grandparents" },
    { name: "Her dad & Lori", balance: false, kind: "grandparents" },
  ],

  // Category applies only to gifts from "Us". The first four make up the checklist.
  categories: ["Want", "Need", "Wear", "Read", "Extra"],
  checklist: ["Want", "Need", "Wear", "Read"],

  // Status progression, in order.
  statuses: ["Idea", "Ordered", "Arrived", "Wrapped"],
};
