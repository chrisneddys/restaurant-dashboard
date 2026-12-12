
export type RecipeIngredientInput = {
  /** Optional — only for updates. */
  id?: string
  /** Exactly one of these two must be set. */
  canonicalIngredientId?: string | null
  componentRecipeId?: string | null
  /** Optional display override. */
  ingredientName?: string | null
  quantity: number
  unit: string
  notes?: string | null
}

export type RecipeInput = {
  id?: string
  itemName: string
  category: string
  /** How many of whatever this makes come out of one batch. Must be > 0. */
  servingSize: number
  /**
   * The unit `servingSize` is measured in — `fl oz`, `lb`, `qt`. Null or
   * omitted means the recipe yields portions and a line drawing on it counts
   * servings. See `Recipe.yieldUnit` in the schema.
   */
  yieldUnit?: string | null
  isSellable: boolean
  notes?: string | null
  foodCostOverride?: number | null
  ingredients: RecipeIngredientInput[]
}
