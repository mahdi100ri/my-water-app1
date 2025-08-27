import React, { useState, useEffect, useMemo, useRef } from 'react';
import { initializeApp } from 'firebase/app';
import { getFirestore, collection, addDoc, onSnapshot, query, orderBy, setLogLevel } from 'firebase/firestore';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';

// --- Firebase Configuration ---
const firebaseConfig = {
    apiKey: process.env.REACT_APP_API_KEY,
    authDomain: process.env.REACT_APP_AUTH_DOMAIN,
    projectId: process.env.REACT_APP_PROJECT_ID,
    appId: process.env.REACT_APP_APP_ID,
};

// --- Firebase Initialization ---
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
setLogLevel('debug');

// --- Helper Functions ---
const formatNumber = (num) => Math.round(num).toLocaleString('fa-IR');
const getColorForConsumption = (value, max) => {
    if (value <= 0 || max <= 0) return 'hsl(0, 70%, 90%)';
    const percentage = Math.min(value / max, 1);
    const hue = (1 - percentage) * 120;
    return `hsl(${hue}, 80%, 85%)`;
};

// --- Main App Component ---
export default function App() {
    const [user, setUser] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isProcessing, setIsProcessing] = useState(false);
    const exportRef = useRef(null);
    const fileInputRef = useRef(null);
    const [activeTab, setActiveTab] = useState('dataEntry');

    const initialUnits = useMemo(() => {
        const units = Array.from({ length: 64 }, (_, i) => ({ id: i + 1, name: `واحد ${i + 1}`, prev: 0, current: 0 }));
        units.push({ id: 65, name: 'عمومی', prev: 0, current: 0 });
        units.push({ id: 66, name: 'تجاری', prev: 0, current: 0 });
        return units;
    }, []);

    const [units, setUnits] = useState(initialUnits);
    const [settings, setSettings] = useState({
        totalBill: 5500000,
        periodName: `دوره ${new Date().toLocaleDateString('fa-IR', { month: 'long' })}`,
        tiers: [
            { upTo: 15, rate: 10000 },
            { upTo: 30, rate: 15000 },
            { upTo: Infinity, rate: 20000 },
        ],
    });
    const [history, setHistory] = useState([]);

    useEffect(() => {
        const scripts = [
            'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
            'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
            'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
        ];
        scripts.forEach(src => {
            if (!document.querySelector(`script[src="${src}"]`)) {
                const script = document.createElement('script');
                script.src = src; script.async = true; document.body.appendChild(script);
            }
        });
    }, []);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
            if (currentUser) {
                setUser(currentUser);
            } else {
                await signInAnonymously(auth);
            }
        });
        return () => unsubscribe();
    }, []);

    useEffect(() => {
        if (!user) return;

        setIsLoading(true);
        const periodsRef = collection(db, `waterBillingPeriods`);
        const q = query(periodsRef, orderBy('timestamp', 'desc'));
        
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const historicalData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            setHistory(historicalData);
            if (historicalData.length > 0) {
                const lastPeriod = historicalData[0];
                const updatedUnits = initialUnits.map(unit => {
                    const lastUnitData = lastPeriod.unitsData.find(u => u.name === unit.name);
                    return { ...unit, prev: lastUnitData ? lastUnitData.current : 0 };
                });
                setUnits(updatedUnits);
                if(lastPeriod.settings && lastPeriod.settings.tiers) {
                    setSettings(s => ({...s, tiers: lastPeriod.settings.tiers}));
                }
            } else {
                setUnits(initialUnits);
            }
            setIsLoading(false);
        }, (error) => { 
            console.error("Error fetching data: ", error); 
            setIsLoading(false); 
        });

        return () => unsubscribe();
    }, [user, initialUnits]);

    const calculationResult = useMemo(() => {
        const processed = units.map(unit => ({ ...unit, consumption: unit.current > unit.prev ? unit.current - unit.prev : 0 }));
        const totalConsumption = processed.reduce((sum, u) => sum + u.consumption, 0);
        
        let tieredCostSum = 0;
        const unitsWithTieredCost = processed.map(unit => {
            let cost = 0;
            let remainingConsumption = unit.consumption;
            let lastTierLimit = 0;
            settings.tiers.forEach(tier => {
                if (remainingConsumption > 0) {
                    const tierConsumption = Math.min(remainingConsumption, tier.upTo - lastTierLimit);
                    cost += tierConsumption * tier.rate;
                    remainingConsumption -= tierConsumption;
                    lastTierLimit = tier.upTo;
                }
            });
            tieredCostSum += cost;
            return { ...unit, tieredCost: cost };
        });

        const discrepancy = settings.totalBill - tieredCostSum;
        const unitsWithFinalCost = unitsWithTieredCost.map(unit => {
            const adjustment = totalConsumption > 0 ? (unit.consumption / totalConsumption) * discrepancy : 0;
            const finalCost = unit.tieredCost + adjustment;
            return { ...unit, cost: finalCost };
        });
        
        const maxConsumption = Math.max(...processed.map(u => u.consumption), 1);

        return { unitsWithFinalCost, totalConsumption, tieredCostSum, discrepancy, maxConsumption };
    }, [units, settings]);

    const { unitsWithFinalCost, totalConsumption, tieredCostSum, discrepancy, maxConsumption } = calculationResult;

    const handleUnitChange = (id, field, value) => setUnits(units.map(u => u.id === id ? { ...u, [field]: parseFloat(value) || 0 } : u));
    const handleSettingsChange = (field, value) => setSettings(prev => ({ ...prev, [field]: (field === 'totalBill') ? parseFloat(value) || 0 : value }));
    const handleTierChange = (index, field, value) => {
        const newTiers = [...settings.tiers];
        newTiers[index][field] = field === 'rate' ? parseFloat(value) || 0 : value;
        setSettings(s => ({ ...s, tiers: newTiers }));
    };
    const addTier = () => setSettings(s => ({ ...s, tiers: [...s.tiers, { upTo: '', rate: 0 }] }));
    const removeTier = (index) => setSettings(s => ({ ...s, tiers: s.tiers.filter((_, i) => i !== index) }));

    const savePeriod = async () => {
        if (!settings.periodName) { alert("لطفاً نام دوره را مشخص کنید."); return; }
        setIsProcessing(true);
        try {
            await addDoc(collection(db, `waterBillingPeriods`), {
                periodName: settings.periodName,
                totalBill: settings.totalBill,
                totalConsumption: totalConsumption,
                unitsData: unitsWithFinalCost.map(({ id, ...rest }) => rest),
                settings: settings,
                timestamp: new Date(),
            });
            setSettings(s => ({ ...s, totalBill: 0, periodName: `دوره ${new Date(new Date().setMonth(new Date().getMonth() + 1)).toLocaleDateString('fa-IR', { month: 'long' })}` }));
        } catch (error) { console.error("Error saving period: ", error); alert("خطا در ذخیره‌سازی دوره!"); } finally { setIsProcessing(false); }
    };

    const exportFile = async (type) => {
        const fileName = `گزارش-آب-${settings.periodName}-${new Date().toLocaleDateString('fa-IR-u-nu-latn').replace(/\//g, '-')}`;
        setIsProcessing(true);
        try {
            if (type === 'pdf') {
                const { jsPDF } = window.jspdf;
                const canvas = await window.html2canvas(exportRef.current, { scale: 2 });
                const imgData = canvas.toDataURL('image/png');
                const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
                const ratio = Math.min(pdf.internal.pageSize.getWidth() / canvas.width, pdf.internal.pageSize.getHeight() / canvas.height);
                pdf.addImage(imgData, 'PNG', 0, 0, canvas.width * ratio, canvas.height * ratio);
                pdf.save(`${fileName}.pdf`);
            } else if (type === 'excel') {
                const wsData = unitsWithFinalCost.map(u => ({
                    "واحد": u.name, "قرائت قبلی": u.prev, "قرائت فعلی": u.current, "مصرف (متر مکعب)": u.consumption, "هزینه (تومان)": Math.round(u.cost)
                }));
                wsData.push({});
                wsData.push({ "واحد": "جمع کل", "مصرف (متر مکعب)": totalConsumption, "هزینه (تومان)": Math.round(calculationResult.unitsWithFinalCost.reduce((s, u) => s + u.cost, 0)) });
                const ws = window.XLSX.utils.json_to_sheet(wsData);
                const wb = window.XLSX.utils.book_new();
                window.XLSX.utils.book_append_sheet(wb, ws, "گزارش مصرف");
                window.XLSX.writeFile(wb, `${fileName}.xlsx`);
            }
        } catch (error) { console.error(`Error exporting ${type}:`, error); alert(`خطا در ایجاد فایل ${type}!`); } finally { setIsProcessing(false); }
    };

    const handleFileUpload = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const bstr = evt.target.result;
                const wb = window.XLSX.read(bstr, { type: 'binary' });
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                const data = window.XLSX.utils.sheet_to_json(ws, { header: 1 });
                const importedUnits = units.map(unit => {
                    const row = data.find(r => r[0] === unit.name);
                    return row ? { ...unit, prev: parseFloat(row[1]) || 0, current: parseFloat(row[2]) || 0 } : unit;
                });
                setUnits(importedUnits);
                alert("اطلاعات با موفقیت از فایل اکسل بارگذاری شد.");
            } catch (error) { console.error("Error importing from Excel:", error); alert("خطا در خواندن فایل اکسل. لطفاً از صحت فرمت فایل مطمئن شوید."); }
        };
        reader.readAsBinaryString(file);
        e.target.value = '';
    };

    if (isLoading) return <div className="flex justify-center items-center h-screen bg-gray-100"><div className="text-xl font-bold">در حال بارگذاری و اتصال به سرور...</div></div>;

    return (
        <div className="bg-gray-100 p-2 md:p-4 min-h-screen" dir="rtl">
            <div className="max-w-7xl mx-auto">
                <header className="bg-white p-4 rounded-xl shadow-md mb-4">
                    <h1 className="text-xl md:text-2xl font-bold text-slate-800 text-center">اپلیکیشن جامع مدیریت قبض آب</h1>
                </header>
                
                <div className="flex border-b border-gray-300 mb-4">
                    <button onClick={() => setActiveTab('dataEntry')} className={`py-2 px-4 font-semibold ${activeTab === 'dataEntry' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}>۱. ورود اطلاعات</button>
                    <button onClick={() => setActiveTab('settings')} className={`py-2 px-4 font-semibold ${activeTab === 'settings' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}>۲. تنظیمات</button>
                    <button onClick={() => setActiveTab('report')} className={`py-2 px-4 font-semibold ${activeTab === 'report' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}>۳. گزارش و خروجی</button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="lg:col-span-2">
                        {activeTab === 'dataEntry' && (
                            <div className="bg-white p-4 rounded-xl shadow-md" ref={exportRef}>
                                <h2 className="text-lg font-bold mb-3 text-center">گزارش دوره: {settings.periodName}</h2>
                                <div className="overflow-auto max-h-[75vh] rounded-lg border">
                                    <table className="w-full border-collapse text-xs md:text-sm">
                                        <thead className="bg-slate-800 text-white sticky top-0 z-10">
                                            <tr>
                                                <th className="p-2 text-right">واحد</th><th className="p-2">قرائت قبلی</th><th className="p-2">قرائت فعلی</th><th className="p-2">مصرف (متر مکعب)</th><th className="p-2">هزینه (تومان)</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {unitsWithFinalCost.map((unit, i) => (
                                                <tr key={unit.id} className={`border-b ${i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}>
                                                    <td className="p-2 font-semibold">{unit.name}</td>
                                                    <td className="p-1">
                                                        {history.length === 0 ? (
                                                            <input type="number" value={unit.prev || ''} onChange={(e) => handleUnitChange(unit.id, 'prev', e.target.value)} className="w-20 p-1 text-center bg-yellow-100 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="0" />
                                                        ) : (
                                                            <span className="p-2 text-center text-gray-500">{unit.prev.toFixed(2)}</span>
                                                        )}
                                                    </td>
                                                    <td className="p-1"><input type="number" value={unit.current || ''} onChange={(e) => handleUnitChange(unit.id, 'current', e.target.value)} className="w-20 p-1 text-center bg-gray-100 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="0" /></td>
                                                    <td className="p-2 text-center font-bold" style={{ backgroundColor: getColorForConsumption(unit.consumption, maxConsumption) }}>{unit.consumption.toFixed(2)}</td>
                                                    <td className="p-2 text-center font-bold text-green-700">{formatNumber(unit.cost)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot className="bg-slate-700 text-white font-bold sticky bottom-0">
                                            <tr>
                                                <td className="p-2" colSpan="3">جمع کل</td><td className="p-2 text-center">{totalConsumption.toFixed(2)}</td><td className="p-2 text-center">{formatNumber(unitsWithFinalCost.reduce((s, u) => s + u.cost, 0))}</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                            </div>
                        )}
                        {activeTab === 'settings' && (
                            <div className="bg-white p-4 rounded-xl shadow-md">
                                <h2 className="text-lg font-bold mb-3">تنظیمات دوره و تعرفه‌ها</h2>
                                <div className="space-y-4">
                                    <div>
                                        <label className="font-semibold block mb-1">نام دوره</label>
                                        <input type="text" value={settings.periodName} onChange={(e) => handleSettingsChange('periodName', e.target.value)} className="w-full p-2 border rounded-lg" />
                                    </div>
                                    <div>
                                        <label className="font-semibold block mb-1">مبلغ کل قبض کنتور اصلی (تومان)</label>
                                        <input type="number" value={settings.totalBill || ''} onChange={(e) => handleSettingsChange('totalBill', e.target.value)} className="w-full p-2 border rounded-lg" placeholder="0" />
                                    </div>
                                    <h3 className="text-md font-bold pt-2">تعریف پلکان مصرف</h3>
                                    {settings.tiers.map((tier, index) => (
                                        <div key={index} className="flex items-center gap-2">
                                            <span>تا</span>
                                            <input type="number" value={tier.upTo === Infinity ? '' : tier.upTo} onChange={e => handleTierChange(index, 'upTo', e.target.value || Infinity)} className="w-20 p-2 border rounded-lg" placeholder="∞" />
                                            <span>متر مکعب، از قرار هر متر مکعب</span>
                                            <input type="number" value={tier.rate || ''} onChange={e => handleTierChange(index, 'rate', e.target.value)} className="w-24 p-2 border rounded-lg" placeholder="0" />
                                            <span>تومان</span>
                                            <button onClick={() => removeTier(index)} className="text-red-500 font-bold">✖</button>
                                        </div>
                                    ))}
                                    <button onClick={addTier} className="text-blue-600 font-semibold">+ افزودن پلکان جدید</button>
                                </div>
                            </div>
                        )}
                        {activeTab === 'report' && (
                            <div className="bg-white p-4 rounded-xl shadow-md">
                                <h2 className="text-lg font-bold mb-3">تاریخچه دوره‌های ذخیره شده</h2>
                                <div className="space-y-2 max-h-96 overflow-y-auto pr-2">
                                    {history.length === 0 ? <p className="text-gray-500">دوره‌ای ذخیره نشده است.</p> : history.map(p => (
                                        <div key={p.id} className="p-3 bg-gray-50 rounded-lg border">
                                            <p className="font-bold">{p.periodName}</p>
                                            <p className="text-sm text-gray-600">مصرف کل: <span className="font-semibold">{p.totalConsumption.toFixed(2)} م.م.</span> | مبلغ کل: <span className="font-semibold">{formatNumber(p.totalBill)} تومان</span></p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                    <div className="space-y-4">
                        <div className="bg-white p-4 rounded-xl shadow-md">
                             <h2 className="text-lg font-bold mb-3">خلاصه محاسبات</h2>
                             <div className="space-y-2 text-sm">
                                <div className="flex justify-between"><span>جمع هزینه طبق پلکان:</span> <span className="font-semibold">{formatNumber(tieredCostSum)} تومان</span></div>
                                <div className="flex justify-between"><span>مبلغ قبض اصلی:</span> <span className="font-semibold">{formatNumber(settings.totalBill)} تومان</span></div>
                                <div className={`flex justify-between font-bold ${discrepancy >= 0 ? 'text-green-600' : 'text-red-600'}`}><span>مابه التفاوت (سرشکن شده):</span> <span>{formatNumber(discrepancy)} تومان</span></div>
                             </div>
                        </div>
                        <div className="bg-white p-4 rounded-xl shadow-md">
                             <h2 className="text-lg font-bold mb-3">عملیات</h2>
                             <div className="space-y-3">
                                <button onClick={savePeriod} disabled={isProcessing} className="w-full bg-blue-600 text-white font-bold py-2 rounded-lg hover:bg-blue-700 disabled:bg-gray-400">ذخیره این دوره</button>
                                <button onClick={() => exportFile('pdf')} disabled={isProcessing} className="w-full bg-green-600 text-white font-bold py-2 rounded-lg hover:bg-green-700 disabled:bg-gray-400">خروجی PDF</button>
                                <button onClick={() => exportFile('excel')} disabled={isProcessing} className="w-full bg-teal-600 text-white font-bold py-2 rounded-lg hover:bg-teal-700 disabled:bg-gray-400">خروجی Excel</button>
                                <button onClick={() => fileInputRef.current.click()} disabled={isProcessing} className="w-full bg-gray-600 text-white font-bold py-2 rounded-lg hover:bg-gray-700 disabled:bg-gray-400">ورود از Excel</button>
                                <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" accept=".xlsx, .xls" />
                             </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
