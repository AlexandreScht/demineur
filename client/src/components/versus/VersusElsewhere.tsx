"use client";

/** Le match a été rejoint depuis un autre onglet : celui-ci ne joue plus tant qu'on ne le reprend pas. */
export default function VersusElsewhere({ onReclaim }: { onReclaim: () => void }) {
  return (
    <div className="result-overlay fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4">
      <div
        role="dialog"
        aria-labelledby="VersusElsewhere-title"
        className="glass-strong glass-tint-amber p-5 md:p-8 rounded-3xl max-w-md w-full text-center"
      >
        <h2 id="VersusElsewhere-title" className="text-xl md:text-2xl font-black mb-4 text-amber-200">
          Match ouvert dans un autre onglet
        </h2>
        <button
          type="button"
          onClick={onReclaim}
          className="w-full py-3.5 md:py-4 bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 font-black text-base md:text-lg rounded-2xl hover:brightness-110 active:scale-[0.98] transition-all"
        >
          Reprendre ici
        </button>
      </div>
    </div>
  );
}
