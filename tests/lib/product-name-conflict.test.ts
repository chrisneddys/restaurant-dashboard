// The name veto every automatic link passes. Pairs are real invoice names
// from the live shadow log (2026-12-19): the first list was confirmed right
// by a person and must never be vetoed; the second was wrong and must be.

import { describe, it, expect } from "vitest"
import { namesConflict, sizesAgree } from "@/lib/product-name-conflict"

const SAME: Array<[string, string]> = [
  ["BEV COCA COLA MEXICAN 24/500ML GLASS", "soda coke mexican glass"],
  ["BEV WATER 35/16.9 OZ PET BTL CRYSTAL GEYSER", "water crystal geyser spring"],
  ["CAN LINER", "can liner 40 x 46 1.5 mil black roll"],
  ["CAN LINER 40X46 1.5MIL BLK CORELESS", "can liner 40 x 46 1.5 mil black roll"],
  ["SOLEX 2 OZ CLEAR PP PORTION CUP", "cup portion plastic 2 oz clear"],
  ["SOLEX 62MM MEDIUM PET LID FOR 1.5, 2, 2.5 OZ PORTION CUPS", "lid portion plastic 1.5, 2, 2.5 oz"],
  ["SYRUP DIET COKE BIB", "syrup diet coca cola"],
  ["Sys Rel Bag Plas Tshrt 11.5x6.5x20 T", "bag t-shirt white 12x7x22 17mic with warning"],
  ["SYS REL BAG PLAS TSHRT 11.5X6.5X20", "bag t-shirt white 12x7x22 17mic with warning"],
  ["VB TRAY FOOD 0.5LB RED PLAID", "tray food paper #50 1/2 lb white red check"],
  ["#50 8 OZ 1/2 LB RED CHECKER PAPER FOOD TRAY", "tray food paper #50 1/2 lb white red check"],
  ["VB TRAY FOOD PPR #50 1/2LB WHT/RED CHECK", "tray food paper #50 1/2 lb white red check"],
  ["Impfrsh Tomato Bulk 5X6 Fresh", "imported fresh tomato bulk 5x6 fresh"],
  ["WHITE INTERFOLD DISPENSER NAPKIN", "napkin dispenser 2-ply 8.5 x 6.5 white"],
  ["CocaCola Syrup Coke Classic 5x1 Bag in Box", "syrup coca cola classic"],
  ['3.125"x220\' THERMAL PAPER REGISTER ROLL BPA & BPS FREE', "paper roll thermal 3-1/8 x 220 ft bpa/bps free"],
  ['9x9x3" WHITE SUGARCANE FIBER HINGED CONTAINER', "container bagasse pf 9x9x3 1-comp"],
  ["CONT FOAM 6X6X3 MED WHITE BAGGED", "container foam 6x6x3 medium white bagged"],
  // case-pack shorthand: count / size
  ["CHEESE AMERICAN 6/5LB", "cheese american 5 lb"],
  ["BEEF PATTY 4/10LB", "beef patty 10lb"],
  ["BAG KRAFT 24/12OZ", "bag kraft 12 oz"],
  ["EarthPlus Lid Plastic Clear Flat with Slot Size 12-20oz", "lid flat clear 16 oz"],
]

const LIDS_THE_SAME: Array<[string, string]> = [
  ["SOLEX 98MM FLAT STRAW SLOT LID FOR 12-24 OZ CLEAR CUPS", "flat straw-slot lids"],
  ["CONTAINER FOAM HINGED LID WHITE", "container foam hinged white 9x6.5x2.5"],
  ["CUP WITH LID CLEAR", "cup clear"],
  ["UNIVERSAL 4 CUP CARRIER HEAVY DUTY KRAFT", "tray pulp 4-cup carrier 8-32 oz"],
  ["LID FLAT STRAW-SLOT CLEAR", "lid flat clear"],
  ["BLACK TRASH BAG", "can liner black roll"],
  ["Syrup Coke Classic 5x1 Bag In Box", "syrup coca cola classic"],
  ["NAPKIN DISPENSER WHITE 500/BAG", "napkin dispenser white"],
  ["STRAWBERRY SYRUP", "syrup strawberry"],
  ["DRINK CUP TRAY 4 CELL PULP", "drink carrier"],
  ["4 CELL CUP HOLDER TRAY", "drink carrier 4 cell"],
  ["KETCHUP DISPENSER BAG 1.5 GAL", "ketchup vol-pak"],
  ["HEINZ KETCHUP FANCY POUCH DISPENSER", "ketchup vol-pack heinz"],
  ["Heinz Ketchup Fcy", "ketchup heinz 33% fancy"],
  ["COFFEE PACKETS 2.5 OZ", "coffee bags"],
  ["WET NAP PACKETS", "wet napkins"],
  ["GUEST TOWEL LINEN LIKE", "linen like napkins"],
]

const DIFFERENT: Array<[string, string]> = [
  ["GROUND BEEF 73/27 HALAL CREEKSTONE", "ground beef fine grnd 73/27 creekstone"],
  ["Container Bagasse PF 9X6 1 Comp Hinged White HO", "container bagasse pf 9x9x3 1-comp"],
  ["Ground Beef 73/27", "ground beef 80/20"],
  ["Tomatoes 5x5 2 Layer", "imported fresh tomato bulk 5x6 fresh"],
  ["TOWEL MULTIFOLD WHITE 1-PLY", "towel multifold kraft 1-ply"],
  ["Earth Plus Napkin Dinner 1 Ply Natural", "napkin dinner 2-ply natural"],
  ["Earth Choice Paper Container Fiber 6x6 1 Compartment", "container foam 6x6x3 medium hinged square"],
  ["SYRUP COKE ZERO BIB", "syrup diet coca cola"],
  ["SYRUP COKE DIET BIB", "syrup coca cola classic"],
  ["CUP PLASTIC 12 OZ CLEAR", "cup plastic 20 oz clear"],
  ["BEEF PATTY 4/10LB", "beef patty 5lb"],
  ["LID FLAT 12-20 OZ", "lid flat 32 oz"],
  ["CAN LINER 22X14X58 1.5 MIL CLR 55GAL", "can liner 40 x 46 1.5 mil black roll"],
  ["GLOVE VINYL LARGE", "glove nitrile large black"],
  ["GLOVE NITRILE SMALL", "glove nitrile large"],
  // 16 oz cups were linked to the burrito bowl's lid on 2026-12-23.
  ["Erthpls Cup RPET 16 OZ", "erthpls lid plastic clear dome for burrito"],
  ["Erthpls Cup Plastic RPET Clear 16 OZ", "erthpls lid plastic clear dome for burrito"],
  ["Erthpls Cup Plastic RPET Clear 16 OZ", "greeno cup pet 20 oz c&d pet"],
  // Everything else a drink or a tray comes with, against each other.
  ["STRAW JUMBO CLEAR PLASTIC", "lid plastic clear dome"],
  ["STRAW PLASTIC CLEAR WRAPPED", "cup plastic clear"],
  ["CUTLERY FORK BLACK PLASTIC", "cutlery knife black plastic"],
  ["BAG CLEAR PLASTIC", "cup clear plastic"],
  ["DISPENSER NAPKIN WHITE", "dispenser towel white"],
  // Ketchup packets were linked to the dispenser pouches on 2026-12-19.
  ["HEINZ KETCHUP PACKETS", "ketchup vol-pack heinz"],
  // A dispenser pouch was linked to the #10 can (#537).
  ["HEINZ KETCHUP FANCY POUCH DISPENSER", "ketchup heinz 33% fancy"],
  ["HEINZ KETCHUP FANCY POUCH DISPENSER", "ketchup packets foil"],
]

describe("namesConflict", () => {
  it.each([...SAME, ...LIDS_THE_SAME])("lets %s link to %s", (a, b) => {
    expect(namesConflict(a, b)).toBe(false)
    expect(namesConflict(b, a)).toBe(false)
  })
  it.each(DIFFERENT)("vetoes %s against %s", (a, b) => {
    expect(namesConflict(a, b)).toBe(true)
    expect(namesConflict(b, a)).toBe(true)
  })
})

describe("sizesAgree", () => {
  it("needs a size on both names, and the same one", () => {
    expect(sizesAgree('6x6x3" WHITE SUGARCANE FIBER HINGED CONTAINER', "bagasse boxes 6x6")).toBe(true)
    expect(sizesAgree('9x6x3" WHITE SUGARCANE FIBER HINGED CONTAINER', "bagasse boxes 6x6")).toBe(false)
    expect(sizesAgree("WHITE SUGARCANE FIBER HINGED CONTAINER", "bagasse boxes 6x6")).toBe(false)
  })
})
