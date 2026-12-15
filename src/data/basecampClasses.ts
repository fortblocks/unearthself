/**
 * Classes and workshops.
 * Leave this empty until a class has a confirmed name, date and price.
 * The classes page renders CLASS_OFFERINGS when it has rows, and a placeholder template when it does not.
 */
export type ClassOffering = {
  id: string;
  name: string;
  description: string;
  date: string;
  time: string;
  price: string;
};

export const CLASS_OFFERINGS: ClassOffering[] = [];
