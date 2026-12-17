const cityNames: Record<string, { ar: string; en: string }> = {
  Riyadh: { ar: 'الرياض', en: 'Riyadh' },
  Jeddah: { ar: 'جدة', en: 'Jeddah' },
  Dammam: { ar: 'الدمام', en: 'Dammam' },
  Makkah: { ar: 'مكة المكرمة', en: 'Makkah' },
  Madinah: { ar: 'المدينة المنورة', en: 'Madinah' },
  Other: { ar: 'مدينة أخرى', en: 'another city' },
  SA: { ar: 'السعودية', en: 'Saudi Arabia' },
};

export function destinationName(destination: string, language: 'ar' | 'en'): string {
  return cityNames[destination]?.[language] || destination;
}
