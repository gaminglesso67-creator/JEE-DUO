import type { SubjectCode } from "@/lib/types";

export const JEE_SYLLABUS: Array<{
  code: SubjectCode;
  name: string;
  order: number;
  chapters: Array<{ name: string; unit: string }>;
}> = [
  {
    code: "physics",
    name: "Physics",
    order: 1,
    chapters: [
      { name: "Units, Dimensions and Measurement", unit: "Mechanics" },
      { name: "Kinematics", unit: "Mechanics" },
      { name: "Laws of Motion", unit: "Mechanics" },
      { name: "Work, Energy and Power", unit: "Mechanics" },
      { name: "Rotational Motion", unit: "Mechanics" },
      { name: "Gravitation", unit: "Mechanics" },
      { name: "Thermodynamics and Kinetic Theory", unit: "Thermal Physics" },
      { name: "Oscillations and Waves", unit: "Waves" },
      { name: "Electrostatics", unit: "Electromagnetism" },
      { name: "Current Electricity", unit: "Electromagnetism" },
      { name: "Magnetic Effects of Current and Magnetism", unit: "Electromagnetism" },
      { name: "Electromagnetic Induction and AC", unit: "Electromagnetism" },
      { name: "Ray and Wave Optics", unit: "Optics" },
      { name: "Dual Nature, Atoms and Nuclei", unit: "Modern Physics" },
      { name: "Semiconductor Electronics", unit: "Modern Physics" },
    ],
  },
  {
    code: "chemistry",
    name: "Chemistry",
    order: 2,
    chapters: [
      { name: "Some Basic Concepts of Chemistry (Mole Concept)", unit: "Physical Chemistry" },
      { name: "Atomic Structure", unit: "Physical Chemistry" },
      { name: "Chemical Bonding and Molecular Structure", unit: "Inorganic Chemistry" },
      { name: "Chemical Thermodynamics", unit: "Physical Chemistry" },
      { name: "Solutions", unit: "Physical Chemistry" },
      { name: "Equilibrium", unit: "Physical Chemistry" },
      { name: "Redox Reactions and Electrochemistry", unit: "Physical Chemistry" },
      { name: "Chemical Kinetics", unit: "Physical Chemistry" },
      { name: "Periodic Classification and p-Block Elements", unit: "Inorganic Chemistry" },
      { name: "d- and f-Block Elements", unit: "Inorganic Chemistry" },
      { name: "Coordination Compounds", unit: "Inorganic Chemistry" },
      { name: "General Organic Chemistry and Hydrocarbons", unit: "Organic Chemistry" },
      { name: "Haloalkanes and Haloarenes", unit: "Organic Chemistry" },
      { name: "Alcohols, Phenols, Ethers and Carbonyl Compounds", unit: "Organic Chemistry" },
      { name: "Amines and Biomolecules", unit: "Organic Chemistry" },
    ],
  },
  {
    code: "mathematics",
    name: "Mathematics",
    order: 3,
    chapters: [
      { name: "Sets, Relations and Functions", unit: "Algebra" },
      { name: "Complex Numbers and Quadratic Equations", unit: "Algebra" },
      { name: "Matrices and Determinants", unit: "Algebra" },
      { name: "Permutations, Combinations and Binomial Theorem", unit: "Algebra" },
      { name: "Sequences and Series", unit: "Algebra" },
      { name: "Limits, Continuity and Differentiability", unit: "Calculus" },
      { name: "Applications of Derivatives", unit: "Calculus" },
      { name: "Integral Calculus", unit: "Calculus" },
      { name: "Differential Equations", unit: "Calculus" },
      { name: "Coordinate Geometry (Straight Lines & Circles)", unit: "Coordinate Geometry" },
      { name: "Conic Sections", unit: "Coordinate Geometry" },
      { name: "Three Dimensional Geometry", unit: "Vectors & 3D" },
      { name: "Vector Algebra", unit: "Vectors & 3D" },
      { name: "Statistics and Probability", unit: "Probability" },
      { name: "Trigonometry", unit: "Trigonometry" },
    ],
  },
];
