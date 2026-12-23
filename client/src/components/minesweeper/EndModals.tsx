"use client";
import { motion, AnimatePresence } from 'framer-motion';

export interface EndModalsProps {
    isGameOver: boolean;
    showGameOverModal: boolean;
    isGameWon: boolean;
    showGameWinModal: boolean;
    canRestart: boolean;
    onRestart: () => void;
    onLeaveRoom: () => void;
    onSetShowGameOverModal: (show: boolean) => void;
    onSetShowGameWinModal: (show: boolean) => void;
}

export default function EndModals({
    isGameOver,
    showGameOverModal,
    isGameWon,
    showGameWinModal,
    canRestart,
    onRestart,
    onLeaveRoom,
    onSetShowGameOverModal,
    onSetShowGameWinModal,
}: EndModalsProps) {
    // GAME OVER OVERLAY + GAME WIN MODAL
    return (
       <AnimatePresence>
            {isGameOver && showGameOverModal && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="result-overlay fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4"
                >
                    <motion.div
                        role="dialog"
                        aria-labelledby="EndModals-title-0"
                        initial={{ scale: 0.9, y: 20 }}
                        animate={{ scale: 1, y: 0 }}
                        className="glass-strong glass-tint-coral p-5 md:p-8 rounded-3xl max-w-md w-full text-center"
                        style={{ boxShadow: '0 30px 80px -20px rgba(0,0,0,0.7), 0 0 60px -10px rgba(251,113,133,0.45)' }}
                    >
                        <h2 id="EndModals-title-0" className="text-3xl md:text-5xl font-black text-rose-300 mb-2 drop-shadow-[0_0_15px_rgba(251,113,133,0.5)]">ÉCHEC CRITIQUE</h2>
                        <p className="text-slate-300 mb-5 md:mb-8 text-base md:text-lg">Vous avez échoué ! (perdant)</p>

                        <div className="flex flex-col gap-3">
                            <button
                                onClick={onRestart}
                                className="w-full py-4 bg-gradient-to-r from-rose-400 to-pink-400 text-slate-950 font-black text-xl transition-all rounded-2xl shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)] hover:brightness-110 active:scale-[0.98]"
                            >
                                RÉESSAYER
                            </button>
                            <button
                                onClick={() => onSetShowGameOverModal(false)}
                                className="w-full py-4 glass glass-sheen text-white font-bold text-xl transition-colors rounded-2xl hover:bg-white/10"
                            >
                                VOIR LE PLATEAU
                            </button>
                            <button
                                onClick={onLeaveRoom}
                                className="w-full py-4 glass-soft text-slate-200 font-black text-xl hover:bg-white/10 transition-colors rounded-2xl"
                            >
                                RETOUR À L&apos;ACCUEIL
                            </button>
                        </div>
                    </motion.div>
                </motion.div>
            )}

            {isGameOver && !showGameOverModal && (
                <motion.div
                    initial={{ y: 100 }}
                    animate={{ y: 0 }}
                    className="result-bar fixed bottom-0 left-0 right-0 z-40 glass-strong border-t border-rose-300/30 p-4"
                >
                    <div className="max-w-7xl mx-auto flex justify-between items-center gap-4 flex-wrap">
                        <div className="flex items-center gap-2">
                             <span className="text-rose-300 font-bold text-xl drop-shadow-[0_0_8px_rgba(251,113,133,0.5)]">PARTIE TERMINÉE</span>
                             <button
                                onClick={() => onSetShowGameOverModal(true)}
                                className="text-sm text-slate-400 hover:text-white underline ml-2"
                             >
                                Voir le menu
                             </button>
                        </div>

                        <div className="flex gap-2">
                            {canRestart && (
                                <button
                                    onClick={onRestart}
                                    className="px-6 py-2 bg-gradient-to-r from-rose-400 to-pink-400 text-slate-950 font-bold rounded-xl shadow-[0_0_18px_rgba(251,113,133,0.4)] hover:brightness-110 transition-all"
                                >
                                    RÉESSAYER
                                </button>
                            )}
                            <button
                                onClick={onLeaveRoom}
                                className="px-6 py-2 glass text-white font-bold rounded-xl hover:bg-white/10 transition-colors"
                            >
                                MENU
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}

            {/* GAME WIN MODAL */}
            {isGameWon && showGameWinModal && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="result-overlay fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4"
                >
                    <motion.div
                        role="dialog"
                        aria-labelledby="EndModals-title-1"
                        initial={{ scale: 0.9, y: 20 }}
                        animate={{ scale: 1, y: 0 }}
                        className="glass-strong glass-tint-mint p-5 md:p-8 rounded-3xl max-w-md w-full text-center"
                        style={{ boxShadow: '0 30px 80px -20px rgba(0,0,0,0.7), 0 0 60px -10px rgba(52,211,153,0.45)' }}
                    >
                        <h2 id="EndModals-title-1" className="text-3xl md:text-5xl font-black text-mint-accent mb-2 drop-shadow-[0_0_15px_rgba(52,211,153,0.5)]">Bravo !</h2>
                        <p className="text-slate-300 mb-5 md:mb-8 text-base md:text-lg">Secteur dégagé avec succès !</p>

                        <div className="flex flex-col gap-3">
                            <button
                                onClick={onRestart}
                                className="w-full py-4 bg-gradient-to-r from-emerald-300 to-teal-400 text-slate-950 font-black text-xl transition-all rounded-2xl shadow-[0_10px_40px_-10px_rgba(52,211,153,0.6)] hover:brightness-110 active:scale-[0.98]"
                            >
                                REJOUER
                            </button>
                            <button
                                onClick={() => onSetShowGameWinModal(false)}
                                className="w-full py-4 glass glass-sheen text-white font-bold text-xl transition-colors rounded-2xl hover:bg-white/10"
                            >
                                VOIR LE PLATEAU
                            </button>
                            <button
                                onClick={onLeaveRoom}
                                className="w-full py-4 glass-soft text-slate-200 font-black text-xl hover:bg-white/10 transition-colors rounded-2xl"
                            >
                                RETOUR À L&apos;ACCUEIL
                            </button>
                        </div>
                    </motion.div>
                </motion.div>
            )}

            {isGameWon && !showGameWinModal && (
                <motion.div
                    initial={{ y: 100 }}
                    animate={{ y: 0 }}
                    className="result-bar fixed bottom-0 left-0 right-0 z-40 glass-strong border-t border-emerald-300/30 p-4"
                >
                    <div className="max-w-7xl mx-auto flex justify-between items-center gap-4 flex-wrap">
                        <div className="flex items-center gap-2">
                             <span className="text-mint-accent font-bold text-xl drop-shadow-[0_0_8px_rgba(52,211,153,0.5)]">VICTOIRE</span>
                             <button
                                onClick={() => onSetShowGameWinModal(true)}
                                className="text-sm text-slate-400 hover:text-white underline ml-2"
                             >
                                Voir le menu
                             </button>
                        </div>

                        <div className="flex gap-2">
                            {canRestart && (
                                <button
                                    onClick={onRestart}
                                    className="px-6 py-2 bg-gradient-to-r from-emerald-300 to-teal-400 text-slate-950 font-bold rounded-xl shadow-[0_0_18px_rgba(52,211,153,0.4)] hover:brightness-110 transition-all"
                                >
                                    REJOUER
                                </button>
                            )}
                            <button
                                onClick={onLeaveRoom}
                                className="px-6 py-2 glass text-white font-bold rounded-xl hover:bg-white/10 transition-colors"
                            >
                                MENU
                            </button>
                        </div>
                    </div>
                </motion.div>
            )}
       </AnimatePresence>
    );
}
