import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Check, RotateCcw } from 'lucide-react';
import { Avatar } from '../ui/Avatar.tsx';
import { DEMO_IMAGES } from '../../utils/media.ts';
import { EDITORIAL_EASE } from '../ui/MotionPrimitives.tsx';

const SERVICES = [
  { id: 'corte', name: 'Corte Degradê', price: 'R$ 65', duration: '40 min' },
  { id: 'combo', name: 'Corte & Barba', price: 'R$ 110', duration: '60 min' },
  { id: 'barba', name: 'Barboterapia', price: 'R$ 55', duration: '30 min' },
];

const BARBERS = [
  { name: 'Lucas', photo: DEMO_IMAGES.barberLucas },
  { name: 'Rafael', photo: DEMO_IMAGES.barberRafael },
  { name: 'Mateus', photo: DEMO_IMAGES.barberMateus },
];

const SLOTS = ['14:00', '14:30', '15:30', '16:00'];

export function ClientPhoneDemo() {
  const [svcIdx, setSvcIdx] = useState(0);
  const [barberIdx, setBarberIdx] = useState(0);
  const [slot, setSlot] = useState('14:30');
  const [confirmed, setConfirmed] = useState(false);

  const selectedSvc = SERVICES[svcIdx];
  const selectedBarber = BARBERS[barberIdx];

  return (
    <section
      id="experiencia"
      className="py-24 sm:py-32 px-5 sm:px-8 bg-[#141416] text-[#FAFAF8] relative overflow-hidden"
    >
      {/* Subtle diagonal lavender light plane */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-40 top-1/2 -translate-y-1/2 w-[560px] h-[560px] rounded-full bg-[#6842FF]/20 blur-[120px]"
      />

      <div className="relative max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
        {/* Heading + owner live agenda panel */}
        <div className="lg:col-span-6 space-y-8 order-2 lg:order-1">
          <div className="space-y-4">
            <p className="text-xs font-semibold text-[#EAE5FF]">Experiência do cliente</p>
            <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-[-0.03em] text-balance leading-[1.08]">
              Do celular do seu cliente diretamente para sua agenda.
            </h2>
            <p className="text-base text-[#EAE5FF]/70 max-w-lg leading-relaxed">
              Simule uma reserva no telefone ao lado. Sem cadastro, sem senha e com atualização instantânea na visão da barbearia.
            </p>
          </div>

          <div className="rounded-3xl bg-white/5 border border-white/10 p-6 space-y-4 backdrop-blur-sm">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
              <span className="text-xs font-semibold text-[#EAE5FF]">Painel do proprietário</span>
              <span className="text-[11px] font-mono text-white/50">Sincronizado</span>
            </div>

            <div className="space-y-2.5 text-sm">
              <div className="px-4 py-3 rounded-2xl bg-white/5 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold">Gabriel M.</p>
                  <p className="text-xs text-white/55">Corte Degradê · Lucas</p>
                </div>
                <span className="font-mono text-xs text-white/70 tabular-nums">13:30</span>
              </div>

              <AnimatePresence mode="wait">
                {confirmed ? (
                  <motion.div
                    key="confirmed-row"
                    initial={{ opacity: 0, y: 12, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.35, ease: EDITORIAL_EASE }}
                    className="px-4 py-3.5 rounded-2xl bg-[#6842FF] text-white flex items-center justify-between gap-3"
                  >
                    <div>
                      <p className="font-bold flex items-center gap-1.5">
                        <Check className="h-4 w-4 text-[#B8F36B]" />
                        Visitante Demo · Nova reserva
                      </p>
                      <p className="text-xs text-white/85">
                        {selectedSvc.name} · {selectedBarber.name} · {selectedSvc.price}
                      </p>
                    </div>
                    <span className="font-mono text-xs font-bold tabular-nums text-[#B8F36B]">
                      {slot}
                    </span>
                  </motion.div>
                ) : (
                  <motion.div
                    key="waiting-row"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="px-4 py-3.5 rounded-2xl border border-dashed border-white/20 text-xs text-white/55"
                  >
                    Aguardando sua reserva demonstrativa no smartphone ao lado...
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {confirmed && (
              <button
                type="button"
                onClick={() => setConfirmed(false)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#EAE5FF] hover:text-white transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Testar outra reserva
              </button>
            )}
          </div>
        </div>

        {/* 3D perspective smartphone interactive mockup */}
        <div className="lg:col-span-6 flex justify-center order-1 lg:order-2 [perspective:1200px]">
          <motion.div
            whileHover={{ rotateY: -2, rotateX: 1, y: -4 }}
            transition={{ duration: 0.4, ease: EDITORIAL_EASE }}
            style={{ rotateY: -8, rotateX: 3 }}
            className="w-full max-w-[320px] rounded-[42px] bg-[#0B0B0D] border-[6px] border-[#2A2A32] p-4 shadow-[0_40px_100px_-24px_rgba(104,66,255,0.38)]"
          >
            {/* Subtle speaker notch */}
            <div className="w-20 h-4 bg-[#1C1C22] rounded-full mx-auto mb-4" aria-hidden="true" />

            <div className="bg-[#FAFAF8] text-[#141416] rounded-[28px] p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[11px] font-medium text-[#5F5F68]">Studio Navalha</p>
                  <p className="font-display text-sm font-extrabold">Reserva rápida</p>
                </div>
                <span className="h-2 w-2 rounded-full bg-[#B8F36B]" aria-hidden="true" />
              </div>

              {/* Service picker */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-[#5F5F68]">Serviço</p>
                <div className="space-y-1.5">
                  {SERVICES.map((svc, idx) => (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => {
                        setSvcIdx(idx);
                        setConfirmed(false);
                      }}
                      className={`w-full px-3 py-2 rounded-xl text-left text-xs flex items-center justify-between transition-colors ${
                        svcIdx === idx
                          ? 'bg-[#141416] text-white'
                          : 'bg-[#F0F0F2] text-[#141416] hover:bg-[#EAE5FF]'
                      }`}
                    >
                      <span className="font-semibold">{svc.name}</span>
                      <span className="font-mono text-[11px] opacity-80 tabular-nums">{svc.price}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Barber avatars */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-[#5F5F68]">Profissional</p>
                <div className="grid grid-cols-3 gap-2">
                  {BARBERS.map((b, idx) => (
                    <button
                      key={b.name}
                      type="button"
                      onClick={() => {
                        setBarberIdx(idx);
                        setConfirmed(false);
                      }}
                      className={`py-2 px-1 rounded-xl flex flex-col items-center gap-1 text-[11px] font-semibold transition-colors ${
                        barberIdx === idx
                          ? 'bg-[#EAE5FF] text-[#6842FF] ring-1 ring-[#6842FF]'
                          : 'bg-[#F0F0F2] text-[#141416]'
                      }`}
                    >
                      <Avatar src={b.photo} name={b.name} size="xs" />
                      <span>{b.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Slots */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-[#5F5F68]">Horário</p>
                <div className="grid grid-cols-4 gap-1.5">
                  {SLOTS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setSlot(t);
                        setConfirmed(false);
                      }}
                      className={`py-1.5 rounded-lg text-[11px] font-mono font-semibold tabular-nums transition-colors ${
                        slot === t
                          ? 'bg-[#6842FF] text-white'
                          : 'bg-[#F0F0F2] text-[#141416] hover:bg-[#EAE5FF]'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setConfirmed(true)}
                className={`w-full py-3 rounded-xl text-xs font-bold transition-colors ${
                  confirmed
                    ? 'bg-[#B8F36B] text-[#141416]'
                    : 'bg-[#6842FF] hover:bg-[#5631F0] text-white'
                }`}
              >
                {confirmed ? 'Reserva enviada ao painel!' : `Confirmar · ${selectedSvc.price}`}
              </button>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
